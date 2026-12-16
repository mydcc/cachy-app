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
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */

/**
 * AST-based scanners for raw semantic colour pairs.
 *
 * The first scanner line-regexed Svelte and CSS sources, which made a `class`
 * attribute spanning lines, a `class:` directive pair and a `<style>` rule
 * three separate special cases. `svelte/compiler` already parses both the
 * markup and the component stylesheet, so the contrast gates read the same
 * syntax the compiler sees.
 *
 * Every scanner also reads string literals inside expressions, `<script>`
 * blocks and `.ts` modules, plus `style` attributes, `style:` directives and
 * SVG colour attributes. A class written as a ternary or an inline colour is
 * still a rendered colour pair, so it must not slip past the markup scan.
 */

import { parse, parseCss } from "svelte/compiler";

interface AstNode {
  type: string;
  start?: number;
  end?: number;
  name?: string;
  attributes?: AstNode[];
  value?: unknown;
  expression?: AstNode;
  data?: string;
  raw?: string;
  property?: string;
  prelude?: AstNode;
  block?: AstNode;
  children?: AstNode[];
  content?: AstNode;
  fragment?: AstNode;
  css?: unknown;
  instance?: AstNode;
  module?: AstNode;
  [key: string]: unknown;
}

export interface CssDeclaration {
  property: string;
  value: string;
}

export interface CssRule {
  selector: string;
  declarations: CssDeclaration[];
}

const SEMANTIC_ROLES = new Set([
  "accent",
  "danger",
  "success",
  "warning",
  "info",
  "primary",
]);
const BACKGROUND_FILL =
  /^(?:[\w-]+:)*!?bg-\[(?:color:)?var\(--([\w-]+)-color\)\]$/;
const GRADIENT_FILL_TOKEN =
  /^(?:[\w-]+:)*!?(?:from|via|to)-\[(?:color:)?var\(--([\w-]+)-color\)\]$/;
const ROLE_LABEL =
  /^(?:[\w-]+:)*!?text-\[(?:color:)?var\(--text-on-([\w-]+)(?:,[^\]]*)?\)\]$/;
const RAW_ROLE_LABEL =
  /^(?:[\w-]+:)*!?text-\[(?:color:)?var\(--([\w-]+)-color\)\]$/;
const ROLE_INK_LABEL =
  /^(?:[\w-]+:)*!?text-\[(?:color:)?var\(--([\w-]+)-ink\)\]$/;
const SURFACE_LABEL =
  /^(?:[\w-]+:)*!?text-\[(?:color:)?var\(--(?:bg|surface)-[\w-]+(?:,[^\]]*)?\)\]$/;
const BTN_LABEL =
  /^(?:[\w-]+:)*!?text-\[(?:color:)?var\(--btn-[\w-]+-text\)\]$/;
const FIXED_INK =
  /^(?:[\w-]+:)*!?(?:text-(?:white|black)|text-\[(?:#fff(?:fff)?|#000(?:000)?)\])$/i;
const BTN_LABEL_IN_VALUE = /\bvar\(--btn-[\w-]+-text\)/;
const FIXED_INK_IN_VALUE =
  /(?:^|[^\w#-])(?:white|black|#fff(?:fff)?|#000(?:000)?)(?![\w-])/i;

function declarationValue(value: string): string {
  return value
      .replace(/!\s*important\s*$/i, "")
      .trim()
      .replace(/\s+/g, " ");
}

const lineStartsCache = new Map<string, number[]>();

function lineOf(source: string, offset: number): number {
  let starts = lineStartsCache.get(source);
  if (!starts) {
    starts = [1];
    for (let index = 0; index < source.length; index++) {
      if (source.charCodeAt(index) === 10) starts.push(index + 1);
    }
    if (lineStartsCache.size > 4096) lineStartsCache.clear();
    lineStartsCache.set(source, starts);
  }
  let low = 0;
  let high = starts.length - 1;
  const position = offset + 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (starts[mid] <= position) low = mid + 1;
    else high = mid - 1;
  }
  return Math.max(1, low);
}

function isNode(value: unknown): value is AstNode {
  return (
      !!value &&
      typeof value === "object" &&
      typeof (value as AstNode).type === "string"
  );
}

const AST_SKIP_KEYS = new Set([
  "parent",
  "metadata",
  "loc",
  "leadingComments",
  "trailingComments",
]);

/** Visit template AST nodes below `node`, skipping metadata and expressions. */
function visit(node: unknown, enter: (node: AstNode) => void): void {
  if (Array.isArray(node)) {
    for (const child of node) visit(child, enter);
    return;
  }
  if (!isNode(node)) return;
  enter(node);
  for (const [key, value] of Object.entries(node)) {
    if (AST_SKIP_KEYS.has(key)) continue;
    if (value && typeof value === "object") visit(value, enter);
  }
}

/**
 * Strings inside a JavaScript expression or module source. Only string-like
 * values matter to the class/colour scanners; numbers and identifiers cannot
 * carry a token.
 */
function extractStringLiterals(
    source: string,
    start = 0,
    end = source.length,
): Array<{ value: string; offset: number }> {
  const out: Array<{ value: string; offset: number }> = [];
  let i = start;
  while (i < end) {
    const char = source[i];
    const next = source[i + 1];
    if (char === "/" && next === "/") {
      while (i < end && source[i] !== "\n") i++;
      continue;
    }
    if (char === "/" && next === "*") {
      const close = source.indexOf("*/", i + 2);
      i = close < 0 || close + 2 > end ? end : close + 2;
      continue;
    }
    if (char !== '"' && char !== "'" && char !== "`") {
      i++;
      continue;
    }
    const quote = char;
    const offset = i;
    let value = "";
    i++;
    while (i < end) {
      const current = source[i];
      if (current === "\\") {
        value += source.slice(i, i + 2);
        i += 2;
        continue;
      }
      if (current === quote) {
        i++;
        break;
      }
      value += current;
      i++;
    }
    out.push({ value, offset });
  }
  return out;
}

const POSSIBLE_SEMANTIC_FILL =
  /(?:bg-\[|(?:from|via|to)-\[|(?:style:)?background(?:-image|-color)?\s*[=:])[^;{}]*var\(--[\w-]+-color\)/;
const POSSIBLE_LABEL =
  /(?:text-(?:white|black)(?![\w-])|(?:style:)?(?:text-\[|color\s*[=:]|fill\s*[=:]|stroke\s*[=:])[^;{}]*(?:--(?:text-on-|btn-|bg-|surface-)[\w-]+|--[\w-]+-color|var\(--btn-[\w-]+-text\)|#(?:fff(?:fff)?|000(?:000)?)\b))/i;

const astCache = new Map<string, AstNode>();

function parseSvelte(source: string): AstNode {
  let ast = astCache.get(source);
  if (!ast) {
    ast = parse(source, { modern: true }) as unknown as AstNode;
    astCache.set(source, ast);
  }
  return ast;
}

function cssRules(stylesheet: unknown, source: string): CssRule[] {
  const rules: CssRule[] = [];
  if (!stylesheet || typeof stylesheet !== "object") return rules;

  const visitStyle = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const child of node) visitStyle(child);
      return;
    }
    if (!isNode(node)) return;
    if (node.type === "Rule") {
      const prelude = node.prelude;
      const selector =
          prelude &&
          typeof prelude.start === "number" &&
          typeof prelude.end === "number"
              ? source
                    .slice(prelude.start, prelude.end)
                    .trim()
                    .replace(/\s+/g, " ")
              : "";
      const declarations: CssDeclaration[] = [];
      for (const child of node.block?.children ?? []) {
        if (child.type !== "Declaration") continue;
        declarations.push({
          property: (child.property ?? "").toLowerCase(),
          value: declarationValue(String(child.value ?? "")),
        });
      }
      rules.push({ selector, declarations });
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === "parent" || key === "metadata" || key === "loc") continue;
      if (value && typeof value === "object") visitStyle(value);
    }
  };

  visitStyle(stylesheet);
  return rules;
}

/** Parse a CSS stylesheet into rules with selector text and declarations. */
export function rulesFromCss(css: string): CssRule[] {
  return cssRules(parseCss(css), css);
}

function rulesFromSvelte(ast: AstNode, source: string): CssRule[] {
  return cssRules(ast.css, source);
}

/** Tokens that can paint text, semantic ink or a fixed hex foreground. */
const ANY_TEXT_TOKEN =
  /^(?:[\w-]+:)*!?(?:text-\[(?:color:)?var\(--[\w-]+(?:-[a-z]+)?(?:,[^\]]*)?\)\]|text-(?:primary|secondary|tertiary))$/;

function staticClassTokens(node: AstNode, source: string): string[] {
  if (!Array.isArray(node.attributes)) return [];
  const tokens: string[] = [];
  for (const attribute of node.attributes) {
    const text = attributeClassText(attribute, source);
    if (text !== null) tokens.push(...classTokens(text));
  }
  return tokens;
}

interface ClassDirectiveGroup {
  condition: string;
  tokens: string[];
  line: number;
}

/** `class:` directive tokens grouped by conditional expression. */
function classDirectiveGroups(node: AstNode, source: string): ClassDirectiveGroup[] {
  if (!Array.isArray(node.attributes)) return [];
  const groups = new Map<string, ClassDirectiveGroup>();
  for (const attribute of node.attributes) {
    if (attribute.type !== "ClassDirective" || !attribute.name) continue;
    const condition =
      attribute.expression && typeof attribute.expression.start === "number"
        ? source
            .slice(
              attribute.expression.start,
              attribute.expression.end ?? attribute.expression.start,
            )
            .trim()
        : "";
    if (!condition) continue;
    const group = groups.get(condition) ?? {
      condition,
      tokens: [],
      line: lineOf(source, attribute.start ?? node.start ?? 0),
    };
    group.tokens.push(attribute.name);
    groups.set(condition, group);
  }
  return [...groups.values()];
}

function classTokens(value: string): string[] {
  return value
      .split(/\s+/)
      .map((token) => token.replace(/^["'`]|["'`]$/g, ""))
      .filter(Boolean);
}

function literalTokens(
    source: string,
    node: { start?: number; end?: number } | undefined,
): string {
  return extractStringLiterals(source, node?.start ?? 0, node?.end ?? source.length)
      .map((literal) => literal.value)
      .join(" ");
}

/** Class text including string literals inside interpolated expressions. */
function attributeClassText(attribute: AstNode, source: string): string | null {
  if (attribute.type !== "Attribute" || attribute.name !== "class") return null;
  if (typeof attribute.value === "string") return attribute.value;
  if (!Array.isArray(attribute.value)) return "";
  return attribute.value
      .map((part) => {
        if (part.type === "Text") return part.data ?? "";
        return literalTokens(source, part);
      })
      .join(" ");
}

/** Raw text of a style attribute or style directive value. */
function attributeValueText(value: unknown, source: string): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    return value
        .map((part) => {
          if (!isNode(part)) return "";
          if (part.type === "Text") return part.data ?? "";
          return literalTokens(source, part);
        })
        .join(" ");
  }
  if (isNode(value)) {
    if (value.type === "Text") return value.data ?? "";
    return literalTokens(source, value);
  }
  return "";
}

interface StyleSite {
  property: string;
  value: string;
  line: number;
}

function parseStyleText(text: string, line: number): StyleSite[] {
  const out: StyleSite[] = [];
  for (const part of text.split(";")) {
    const match = /^\s*([-\w]+)\s*:\s*([\s\S]*?)\s*$/.exec(part);
    if (!match) continue;
    const value = match[2]
        .replace(/^["']|["']$/g, "")
        .replace(/\s+/g, " ")
        .trim();
    if (!value) continue;
    out.push({ property: match[1].toLowerCase(), value, line });
  }
  return out;
}

function nodeStyleSites(node: AstNode, source: string): StyleSite[] {
  const out: StyleSite[] = [];
  if (!Array.isArray(node.attributes)) return out;
  for (const attribute of node.attributes) {
    if (attribute.type === "Attribute" && attribute.name === "style") {
      const line = lineOf(source, attribute.start ?? node.start ?? 0);
      out.push(
          ...parseStyleText(attributeValueText(attribute.value, source), line),
      );
    }
    if (attribute.type === "StyleDirective" && attribute.name) {
      const line = lineOf(source, attribute.start ?? node.start ?? 0);
      const value = attributeValueText(attribute.value, source);
      if (value) {
        out.push({
          property: attribute.name.toLowerCase(),
          value: value.replace(/\s+/g, " ").trim(),
          line,
        });
      }
    }
  }
  return out;
}

interface TokenSite {
  tokens: string[];
  line: number;
}

function tokenSites(path: string, source: string, ast: AstNode | null): TokenSite[] {
  const sites: TokenSite[] = [];
  if (path.endsWith(".css")) return sites;
  if (!ast) {
    // TypeScript / JavaScript modules: class maps live in string literals.
    for (const literal of extractStringLiterals(source)) {
      const tokens = classTokens(literal.value);
      if (tokens.length > 0) {
        sites.push({ tokens, line: lineOf(source, literal.offset) });
      }
    }
    return sites;
  }

  visit(ast.fragment, (node) => {
    if (!Array.isArray(node.attributes)) return;
    for (const attribute of node.attributes) {
      const text = attributeClassText(attribute, source);
      if (text === null) continue;
      sites.push({
        tokens: classTokens(text),
        line: lineOf(source, attribute.start ?? node.start ?? 0),
      });
    }
  });

  for (const script of [ast.instance, ast.module]) {
    const content = script?.content;
    if (!content) continue;
    const start = typeof content.start === "number" ? content.start : 0;
    const end = typeof content.end === "number" ? content.end : source.length;
    for (const literal of extractStringLiterals(source, start, end)) {
      const tokens = classTokens(literal.value);
      if (tokens.length > 0) {
        sites.push({ tokens, line: lineOf(source, literal.offset) });
      }
    }
  }
  return sites;
}

function semanticRolesInValue(value: string): string[] {
  const roles = new Set<string>();
  for (const match of value.matchAll(/var\(--([\w-]+)-color\)/g)) {
    if (SEMANTIC_ROLES.has(match[1])) roles.add(match[1]);
  }
  return [...roles];
}

function tokenFillRoles(tokens: string[]): string[] {
  return tokens
      .map((token) => {
        const role =
          BACKGROUND_FILL.exec(token)?.[1] ??
          GRADIENT_FILL_TOKEN.exec(token)?.[1];
        return role && SEMANTIC_ROLES.has(role) ? role : undefined;
      })
      .filter((role): role is string => role !== undefined);
}

function hasRoleLabel(tokens: string[]): boolean {
  return tokens.some(
      (token) =>
          ROLE_LABEL.test(token) ||
          RAW_ROLE_LABEL.test(token) ||
          ROLE_INK_LABEL.test(token) ||
          SURFACE_LABEL.test(token) ||
          BTN_LABEL.test(token) ||
          FIXED_INK.test(token),
  );
}

function hasBtnOrFixedInValue(value: string): boolean {
  return BTN_LABEL_IN_VALUE.test(value) || FIXED_INK_IN_VALUE.test(value);
}

function getAst(source: string): AstNode | null {
  return parseSvelte(source);
}

/**
 * Component sites that paint a failing semantic fill directly with a
 * semantic label, or a CSS rule with that fill and any explicit text colour.
 */
export function rawSemanticPairSites(
    path: string,
    source: string,
    roles: Iterable<string>,
): string[] {
  const roleSet = new Set(roles);
  if (roleSet.size === 0 || !POSSIBLE_SEMANTIC_FILL.test(source)) return [];
  const found = new Set<string>();
  const isSvelte = path.endsWith(".svelte");
  const ast = isSvelte ? getAst(source) : null;
  const isTintOnly = (value: string): boolean =>
      /^color-mix\(/.test(value) && !/gradient\(/.test(value);
  const isBackgroundProperty = (property: string): boolean =>
      property === "background" ||
      property === "background-color" ||
      property === "background-image";

  if (!path.endsWith(".css")) {
    for (const site of tokenSites(path, source, ast)) {
      const fills = tokenFillRoles(site.tokens).filter((role) => roleSet.has(role));
      if (fills.length > 0 && hasRoleLabel(site.tokens)) {
        for (const role of fills) {
          found.add(`${path}:${site.line} ${role} utility pair`);
        }
      }
    }

    // Inline style declarations: a raw fill + a label on the same element,
    // including one half supplied by the class attribute or a class: directive.
    if (ast) {
      visit(ast.fragment, (node) => {
        if (!Array.isArray(node.attributes)) return;
        const tokens = staticClassTokens(node, source);
        const styles = nodeStyleSites(node, source);
        const styleFills = new Set<string>();
        for (const style of styles) {
          if (!isBackgroundProperty(style.property) || isTintOnly(style.value)) {
            continue;
          }
          for (const role of semanticRolesInValue(style.value)) {
            if (roleSet.has(role)) styleFills.add(role);
          }
        }
        const labelFromStyle = styles.some(
            (style) =>
                style.property === "color" &&
                style.value !== "" &&
                style.value !== "inherit" &&
                style.value !== "transparent",
        );
        const fills = [...new Set([...tokenFillRoles(tokens), ...styleFills])].filter(
            (role) => roleSet.has(role),
        );
        const hasLabel = hasRoleLabel(tokens) || labelFromStyle;
        if (fills.length > 0 && hasLabel) {
          const line = lineOf(
              source,
              node.attributes?.[0]?.start ?? node.start ?? 0,
          );
          for (const role of fills) {
            const alreadyUtility =
                tokenFillRoles(tokens).includes(role) && hasRoleLabel(tokens);
            if (!alreadyUtility) {
              found.add(`${path}:${line} ${role} style pair`);
            }
          }
        }

        for (const group of classDirectiveGroups(node, source)) {
          const groupTokens = [...tokens, ...group.tokens];
          const groupHasLabel = hasRoleLabel(groupTokens);
          if (!groupHasLabel) continue;
          for (const role of new Set(tokenFillRoles(groupTokens))) {
            if (!roleSet.has(role)) continue;
            const alreadyUtility =
                tokenFillRoles(tokens).includes(role) && hasRoleLabel(tokens);
            if (!alreadyUtility) {
              found.add(`${path}:${group.line} ${role} class pair`);
            }
          }
        }
      });
    }

    const rules = path.endsWith(".svelte")
        ? rulesFromSvelte(ast!, source)
        : [];
    for (const rule of rules) {
      const background =
          rule.declarations.find(
              (d) =>
                  isBackgroundProperty(d.property) &&
                  !isTintOnly(d.value) &&
                  semanticRolesInValue(d.value).length > 0,
          )?.value ?? "";
      const colour =
          rule.declarations.find((d) => d.property === "color")?.value ?? "";
      if (!colour || !background) continue;
      for (const role of roleSet) {
        if (semanticRolesInValue(background).includes(role)) {
          found.add(`${path} ${rule.selector} ${role} rule pair`);
        }
      }
    }
  } else {
    for (const rule of rulesFromCss(source)) {
      const background =
          rule.declarations.find(
              (d) =>
                  isBackgroundProperty(d.property) &&
                  !isTintOnly(d.value) &&
                  semanticRolesInValue(d.value).length > 0,
          )?.value ?? "";
      const colour =
          rule.declarations.find((d) => d.property === "color")?.value ?? "";
      if (!colour || !background) continue;
      for (const role of roleSet) {
        if (semanticRolesInValue(background).includes(role)) {
          found.add(`${path} ${rule.selector} ${role} rule pair`);
        }
      }
    }
  }

  return [...found].sort();
}

/**
 * Any semantic fill under a role button label or fixed white/black ink.
 * Independent of which theme currently fails: no theme promises that pair.
 */
export function mixedSemanticPairs(path: string, source: string): string[] {
  if (
    !POSSIBLE_SEMANTIC_FILL.test(source) ||
    !POSSIBLE_LABEL.test(source)
  ) {
    return [];
  }
  const found = new Set<string>();
  const isFill = (token: string): boolean => {
    const role =
      BACKGROUND_FILL.exec(token)?.[1] ??
      GRADIENT_FILL_TOKEN.exec(token)?.[1];
    return role !== undefined && SEMANTIC_ROLES.has(role);
  };
  const isBackground = (declaration: CssDeclaration): boolean =>
      declaration.property === "background" ||
      declaration.property === "background-color" ||
      declaration.property === "background-image";
  const isLabel = (token: string) => BTN_LABEL.test(token) || FIXED_INK.test(token);

  const scanTokens = (tokens: string[], line: number): void => {
    if (tokens.some(isFill) && tokens.some(isLabel)) {
      found.add(`${path}:${line} fill/ink utility pair`);
    }
  };

  if (path.endsWith(".css")) {
    for (const rule of rulesFromCss(source)) {
      const background = rule.declarations.find(isBackground)?.value;
      const colour = rule.declarations.find((d) => d.property === "color")?.value;
      if (
        background &&
        semanticRolesInValue(background).length > 0 &&
        colour &&
        hasBtnOrFixedInValue(colour)
      ) {
        found.add(`${path} ${rule.selector}`);
      }
    }
    return [...found].sort();
  }

  const ast = path.endsWith(".svelte") ? getAst(source) : null;
  for (const site of tokenSites(path, source, ast)) {
    scanTokens(site.tokens, site.line);
  }
  if (ast) {
    for (const rule of rulesFromSvelte(ast, source)) {
      const background = rule.declarations.find(isBackground)?.value;
      const colour = rule.declarations.find((d) => d.property === "color")?.value;
      if (
        background &&
        semanticRolesInValue(background).length > 0 &&
        colour &&
        hasBtnOrFixedInValue(colour)
      ) {
        found.add(`${path} ${rule.selector}`);
      }
    }
    visit(ast.fragment, (node) => {
      if (!Array.isArray(node.attributes)) return;
      const tokens: string[] = [];
      for (const attribute of node.attributes) {
        const text = attributeClassText(attribute, source);
        if (text !== null) tokens.push(...classTokens(text));
      }
      const styles = nodeStyleSites(node, source);
      const fillStyle = styles.find(
          (style) => isBackground(style) && semanticRolesInValue(style.value).length > 0,
      );
      const labelStyle = styles.find(
          (style) => style.property === "color" && hasBtnOrFixedInValue(style.value),
      );
      if ((fillStyle || tokens.some(isFill)) && (labelStyle || tokens.some(isLabel))) {
        const line = lineOf(source, node.attributes?.[0]?.start ?? node.start ?? 0);
        found.add(
            `${path}:${line} ${fillStyle || labelStyle ? "fill/ink style pair" : "fill/ink utility pair"}`,
        );
      }

      const groups = new Map<string, string[]>();
      for (const attribute of node.attributes) {
        if (attribute.type !== "ClassDirective") continue;
        const condition =
            attribute.expression && typeof attribute.expression.start === "number"
                ? source
                      .slice(
                          attribute.expression.start,
                          attribute.expression.end ?? attribute.expression.start,
                      )
                      .trim()
                : "";
        if (!condition) continue;
        const list = groups.get(condition) ?? [];
        if (attribute.name) list.push(attribute.name);
        groups.set(condition, list);
      }
      for (const [condition, directiveTokens] of groups) {
        if (
          directiveTokens.some(isFill) &&
          directiveTokens.some(isLabel)
        ) {
          found.add(`${path}: class: {${condition}}`);
        }
      }
    });
  }
  return [...found].sort();
}

const FOCUS_VALUE_TOKEN =
  /(?:^|[\s:!])(?:[\w-]+:)*(?:peer-|group-)?focus(?:-visible|-within)?:[^\s]*(?:ring|outline|border|shadow)[^\s]*var\(--accent-color\)/;
const TINT_FILL =
  /^(?:[\w-]+:)*!?bg-\[(?:color:)?var\(--([\w-]+)-color\)\]\/\S+$/;
const RAW_BG_TOKEN =
  /^(?:[\w-]+:)*!?bg-\[(?:color:)?var\(--([\w-]+)-color\)\]$/;
const OPACITY_BG_TOKEN = /^(?:[\w-]+:)*!?bg-opacity-(?!0\b)[\d.]+$/;
const TINT_LABEL =
  /^(?:[\w-]+:)*!?text-\[(?:color:)?var\(--(?:text-on-)?([\w-]+)-(?:color|ink)(?:,[^\]]*)?\)\]$/;
const RAW_FOREGROUND_TOKEN =
  /^(?:[\w-]+:)*!?(?:text|fill|stroke)-\[(?:color:)?var\(--([\w-]+)-color\)\]$/;
const HARDCODED_FOREGROUND_TOKEN =
  /^(?:[\w-]+:)*!?text-\[#[0-9a-f]{3,8}\]$/i;

function isFocusIndicatorToken(token: string): boolean {
  if (!token.includes("focus") || !token.includes("var(--accent-color)")) {
    return false;
  }
  return FOCUS_VALUE_TOKEN.test(token) || FOCUS_VALUE_TOKEN.test(` ${token}`);
}

function isFocusDeclaration(property: string, value: string): boolean {
  if (!value.includes("var(--accent-color)")) return false;
  return (
    property === "border" ||
    property === "border-color" ||
    /^border-(?:top|right|bottom|left|inline|block)(?:-(?:color|width|style))?$/.test(
      property,
    ) ||
    property === "box-shadow" ||
    property.startsWith("outline")
  );
}

function tintRolesFromTokens(tokens: string[]): string[] {
  const roles = new Set<string>();
  const hasOpacity = tokens.some((token) => OPACITY_BG_TOKEN.test(token));
  for (const token of tokens) {
    const tint = TINT_FILL.exec(token)?.[1];
    if (tint && SEMANTIC_ROLES.has(tint)) {
      roles.add(tint);
      continue;
    }
    if (hasOpacity) {
      const raw = RAW_BG_TOKEN.exec(token)?.[1];
      if (raw && SEMANTIC_ROLES.has(raw)) roles.add(raw);
    }
  }
  return [...roles];
}

function tintLabelsFromTokens(tokens: string[]): string[] {
  const roles = new Set<string>();
  for (const token of tokens) {
    const tint = TINT_LABEL.exec(token)?.[1];
    if (tint && SEMANTIC_ROLES.has(tint)) roles.add(tint);
  }
  return [...roles];
}

/**
 * Focus indicators that bypass the gated `--focus-ring-color` token and paint
 * the raw accent instead. A focus outline, ring or border using an accent that
 * misses 3:1 on a surface disappears for that theme; the token exists so the
 * palette can repair it in one place.
 */
export function focusIndicatorSites(path: string, source: string): string[] {
  const found = new Set<string>();
  if (!source.includes("--accent-color") || !/focus/i.test(source)) return [];

  if (path.endsWith(".css")) {
    for (const rule of rulesFromCss(source)) {
      if (!/:focus/.test(rule.selector)) continue;
      for (const declaration of rule.declarations) {
        if (isFocusDeclaration(declaration.property, declaration.value)) {
          found.add(`${path} ${rule.selector} ${declaration.property}`);
        }
      }
    }
    return [...found].sort();
  }

  const ast = path.endsWith(".svelte") ? getAst(source) : null;
  if (!ast) {
    for (const site of tokenSites(path, source, null)) {
      for (const token of site.tokens) {
        if (isFocusIndicatorToken(token)) {
          found.add(`${path}:${site.line} ${token}`);
        }
      }
    }
    return [...found].sort();
  }

  visit(ast.fragment, (node) => {
    if (!Array.isArray(node.attributes)) return;
    for (const attribute of node.attributes) {
      const text =
          attribute.type === "ClassDirective"
              ? (attribute.name ?? "")
              : attributeClassText(attribute, source);
      if (text === null) continue;
      const line = lineOf(source, attribute.start ?? node.start ?? 0);
      for (const token of classTokens(text)) {
        if (isFocusIndicatorToken(token)) {
          found.add(`${path}:${line} ${token}`);
        }
      }
    }
  });
  // Class strings inside `<script>` (component maps or utility constants).
  for (const site of tokenSites(path, source, ast)) {
    for (const token of site.tokens) {
      if (isFocusIndicatorToken(token)) {
        found.add(`${path}:${site.line} ${token}`);
      }
    }
  }
  if (path.endsWith(".svelte")) {
    for (const rule of rulesFromSvelte(ast, source)) {
      if (!/:focus/.test(rule.selector)) continue;
      for (const declaration of rule.declarations) {
        if (isFocusDeclaration(declaration.property, declaration.value)) {
          found.add(`${path} ${rule.selector} ${declaration.property}`);
        }
      }
    }
  }
  return [...found].sort();
}

/**
 * Semantic text painted on its own translucent semantic tint
 * (`bg-[var(--danger-color)]/10 text-[var(--danger-color)]`). The tint lowers
 * the effective contrast below the raw pair, and several themes are already
 * below 3:1; the solid `--btn-<role>-bg` / `--btn-<role>-text` pair is gated.
 */
export function tintedSemanticPairSites(
    path: string,
    source: string,
): string[] {
  if (
    !/bg-\[(?:color:)?var\(--[\w-]+-color\)\]|bg-opacity-|background(?:-color|-image)?\s*:[^;}]*var\(--[\w-]+-color\)|color-mix\([^)]*var\(--[\w-]+-color\)/.test(
      source,
    )
  ) {
    return [];
  }
  const found = new Set<string>();
  const ast = path.endsWith(".svelte") ? getAst(source) : null;

  const scanTokens = (tokens: string[], line: number): void => {
    const tints = tintRolesFromTokens(tokens);
    const labels = tintLabelsFromTokens(tokens);
    for (const role of tints) {
      if (labels.includes(role)) {
        found.add(`${path}:${line} ${role} tint pair`);
      }
    }
  };

  if (!path.endsWith(".css")) {
    for (const site of tokenSites(path, source, ast)) {
      scanTokens(site.tokens, site.line);
    }
    if (ast) {
      // Class: directives grouped by conditional expression.
      visit(ast.fragment, (node) => {
        if (!Array.isArray(node.attributes)) return;
        const groups = new Map<string, string[]>();
        for (const attribute of node.attributes) {
          if (attribute.type !== "ClassDirective") continue;
          const condition =
              attribute.expression && typeof attribute.expression.start === "number"
                  ? source
                        .slice(
                            attribute.expression.start,
                            attribute.expression.end ?? attribute.expression.start,
                        )
                        .trim()
                  : "";
          if (!condition) continue;
          const list = groups.get(condition) ?? [];
          if (attribute.name) list.push(attribute.name);
          groups.set(condition, list);
        }
        for (const [condition, tokens] of groups) {
          const tints = tintRolesFromTokens(tokens);
          const labels = tintLabelsFromTokens(tokens);
          for (const role of tints) {
            if (labels.includes(role)) {
              found.add(`${path} ${role} class: {${condition}} tint pair`);
            }
          }
        }
      });

      // Inline style declarations and node-local style/class combinations.
      visit(ast.fragment, (node) => {
        if (!Array.isArray(node.attributes)) return;
        const tokens: string[] = [];
        for (const attribute of node.attributes) {
          const text = attributeClassText(attribute, source);
          if (text !== null) tokens.push(...classTokens(text));
        }
        const styles = nodeStyleSites(node, source);
        const styleBackground = styles.find(
            (style) =>
                (style.property === "background" ||
                    style.property === "background-color" ||
                    style.property === "background-image") &&
                /var\(--[\w-]+-color\)/.test(style.value),
        );
        const styleLabel = styles.find(
            (style) =>
                style.property === "color" &&
                /var\(--(?:[\w-]+-color|[\w-]+-ink)\)/.test(style.value),
        );
        if (!styleBackground && !styleLabel) return;
        const fills = new Set<string>(tintRolesFromTokens(tokens));
        if (styleBackground) {
          for (const role of semanticRolesInValue(styleBackground.value)) {
            fills.add(role);
          }
        }
        const labels = new Set<string>(tintLabelsFromTokens(tokens));
        if (styleLabel) {
          const match = /var\(--([\w-]+)-(?:color|ink)\)/.exec(styleLabel.value);
          if (match && SEMANTIC_ROLES.has(match[1])) labels.add(match[1]);
        }
        const line = lineOf(source, node.attributes?.[0]?.start ?? node.start ?? 0);
        for (const role of fills) {
          if (labels.has(role)) {
            found.add(`${path}:${line} ${role} tint pair`);
          }
        }
      });

      // A tinted ancestor behind text/icon tokens in any descendant.
      const walk = (value: unknown, inherited: Set<string>): void => {
        if (Array.isArray(value)) {
          for (const child of value) walk(child, inherited);
          return;
        }
        if (!isNode(value)) return;
        const node = value;
        const tokens = staticClassTokens(node, source);
        if (Array.isArray(node.attributes)) {
          for (const attribute of node.attributes) {
            if (attribute.type === "ClassDirective" && attribute.name) {
              tokens.push(attribute.name);
            }
          }
        }
        const ownTints = new Set<string>(tintRolesFromTokens(tokens));
        for (const style of nodeStyleSites(node, source)) {
          if (
            (style.property === "background" ||
              style.property === "background-color" ||
              style.property === "background-image") &&
            /var\(--[\w-]+-color\)/.test(style.value)
          ) {
            for (const role of semanticRolesInValue(style.value)) {
              if (SEMANTIC_ROLES.has(role)) ownTints.add(role);
            }
          }
        }
        const active = new Set(inherited);
        for (const role of ownTints) active.add(role);
        if (
          active.size > 0 &&
          tokens.some((token) => ANY_TEXT_TOKEN.test(token))
        ) {
          const line = lineOf(
              source,
              node.attributes?.[0]?.start ?? node.start ?? 0,
          );
          for (const role of active) {
            found.add(`${path}:${line} ${role} tint pair`);
          }
        }
        for (const [key, child] of Object.entries(node)) {
          if (AST_SKIP_KEYS.has(key) || key === "attributes") continue;
          if (child && typeof child === "object") walk(child, active);
        }
      };
      walk(ast.fragment, new Set());

      if (path.endsWith(".svelte")) {
        for (const rule of rulesFromSvelte(ast, source)) {
          const background = rule.declarations.find(
              (d) =>
                  d.property === "background" ||
                  d.property === "background-color" ||
                  d.property === "background-image",
          )?.value;
          const colour = rule.declarations.find((d) => d.property === "color")?.value;
          if (!background || !colour) continue;
          const tinted =
              /color-mix\(|opacity\b/.test(background) ||
              rule.declarations.some((d) => d.property === "opacity");
          if (!tinted) continue;
          for (const role of semanticRolesInValue(background)) {
            if (
              colour.includes(`var(--${role}-color)`) ||
              colour.includes(`var(--${role}-ink)`) ||
              colour.includes(`var(--text-on-${role})`)
            ) {
              found.add(`${path} ${rule.selector} ${role} tint pair`);
            }
          }
        }
      }
    }
  } else {
    for (const rule of rulesFromCss(source)) {
      const background = rule.declarations.find(
          (d) =>
              d.property === "background" ||
              d.property === "background-color" ||
              d.property === "background-image",
      )?.value;
      const colour = rule.declarations.find((d) => d.property === "color")?.value;
      if (!background || !colour) continue;
      const tinted =
          /color-mix\(|opacity\b/.test(background) ||
          rule.declarations.some((d) => d.property === "opacity");
      if (!tinted) continue;
      for (const role of semanticRolesInValue(background)) {
        if (
          colour.includes(`var(--${role}-color)`) ||
          colour.includes(`var(--${role}-ink)`) ||
          colour.includes(`var(--text-on-${role})`)
        ) {
          found.add(`${path} ${rule.selector} ${role} tint pair`);
        }
      }
    }
  }
  return [...found].sort();
}

/**
 * Raw semantic colour used as a foreground instead of the readable `--*-ink`
 * family: CSS `color`, Tailwind `text-[var(--<role>-color)]`, inline style
 * colour, or SVG text fill/stroke. Decorative chart geometry is not a text
 * foreground and stays outside this gate.
 */
export function rawSemanticForegroundSites(
    path: string,
    source: string,
): string[] {
  if (!/var\(--[\w-]+-color\)|text-\[#/.test(source)) return [];
  const found = new Set<string>();

  const scanTokens = (tokens: string[], line: number): void => {
    for (const token of tokens) {
      if (HARDCODED_FOREGROUND_TOKEN.test(token)) {
        found.add(`${path}:${line} ${token}`);
        continue;
      }
      const role = RAW_FOREGROUND_TOKEN.exec(token)?.[1];
      if (role && SEMANTIC_ROLES.has(role)) {
        found.add(`${path}:${line} ${token}`);
      }
    }
  };

  const scanRule = (rule: CssRule): void => {
    const textSelector = /(?:^|[\s,>+~])(?:svg|text|tspan)\b/.test(rule.selector);
    for (const declaration of rule.declarations) {
      const isFillStroke =
          declaration.property === "fill" || declaration.property === "stroke";
      if (declaration.property !== "color" && !(isFillStroke && textSelector)) {
        continue;
      }
      for (const role of semanticRolesInValue(declaration.value)) {
        found.add(
            `${path} ${rule.selector} ${declaration.property} ${role}`,
        );
      }
    }
  };

  if (path.endsWith(".css")) {
    for (const rule of rulesFromCss(source)) scanRule(rule);
    return [...found].sort();
  }

  const ast = path.endsWith(".svelte") ? getAst(source) : null;
  for (const site of tokenSites(path, source, ast)) {
    scanTokens(site.tokens, site.line);
  }
  if (!ast) return [...found].sort();

  visit(ast.fragment, (node) => {
    const isSvgText =
        node.name === "text" || node.name === "tspan" || node.type === "Text";
    for (const style of nodeStyleSites(node, source)) {
      const isFillStroke = style.property === "fill" || style.property === "stroke";
      if (style.property !== "color" && !(isFillStroke && isSvgText)) continue;
      const roles = semanticRolesInValue(style.value);
      if (roles.length > 0) {
        found.add(
            `${path}:${style.line} style ${style.property} ${roles.join(",")}`,
        );
      }
    }
    if (!Array.isArray(node.attributes)) return;
    const lineOfNode = (attribute: AstNode): number =>
        lineOf(source, attribute.start ?? node.start ?? 0);
    for (const attribute of node.attributes) {
      if (attribute.type === "ClassDirective") {
        if (attribute.name) {
          scanTokens(classTokens(attribute.name), lineOfNode(attribute));
        }
        continue;
      }
      if (attribute.type !== "Attribute") continue;
      if (attribute.name === "class" || attribute.name === "style") continue;
      if (attribute.name === "fill" || attribute.name === "stroke") {
        if (!isSvgText) continue;
        const value = attributeValueText(attribute.value, source);
        for (const role of semanticRolesInValue(value)) {
          found.add(`${path}:${lineOfNode(attribute)} ${attribute.name} ${role}`);
        }
        continue;
      }
      // Component props (e.g. extraClasses) can carry utility tokens too.
      const raw = attributeValueText(attribute.value, source);
      if (
        raw.includes("var(--") ||
        raw.includes("text-[#") ||
        raw.includes("fill-[") ||
        raw.includes("stroke-[")
      ) {
        scanTokens(classTokens(raw), lineOfNode(attribute));
      }
    }
  });
  if (path.endsWith(".svelte")) {
    for (const rule of rulesFromSvelte(ast, source)) scanRule(rule);
  }
  return [...found].sort();
}
