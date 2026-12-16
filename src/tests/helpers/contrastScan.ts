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
 */

import { parse, parseCss } from "svelte/compiler";

interface AstNode {
  type: string;
  start?: number;
  end?: number;
  name?: string;
  attributes?: AstNode[];
  value?: Array<AstNode> | string;
  expression?: AstNode;
  data?: string;
  property?: string;
  prelude?: AstNode;
  block?: AstNode;
  children?: AstNode[];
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
const SEMANTIC_FILL_IN_VALUE = /\bvar\(--(?:accent|danger|success|warning|info|primary)-color\)/;
const BACKGROUND_FILL =
  /^(?:[\w-]+:)*!?bg-\[var\(--([\w-]+)-color\)\]$/;
const ROLE_LABEL =
  /^(?:[\w-]+:)*!?text-\[var\(--text-on-([\w-]+)(?:,[^\]]*)?\)\]$/;
const BTN_LABEL = /^(?:[\w-]+:)*!?text-\[var\(--btn-[\w-]+-text\)\]$/;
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

function lineOf(source: string, offset: number): number {
  return source.slice(0, offset).split("\n").length;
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
  "expression",
  "leadingComments",
  "trailingComments",
]);

/** Visit template AST nodes below `node`, skipping JavaScript expressions. */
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

const POSSIBLE_FILL =
  /bg-\[var\(--[\w-]+-color\)\]|background(?:-color)?\s*:[^;]*var\(--[\w-]+-color\)/;
const POSSIBLE_FIXED_OR_ROLE_LABEL =
  /text-\[var\(--(?:text-on-|btn-)[\w-]+|text-(?:white|black)|text-\[#|color\s*:/i;

function parseSvelte(source: string): AstNode {
  return parse(source, { modern: true }) as unknown as AstNode;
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

function classTokens(value: string): string[] {
  return value.split(/\s+/).filter(Boolean);
}

/** The static text of one class attribute; expressions contribute a gap. */
function staticClassText(attribute: AstNode): string | null {
  if (attribute.type !== "Attribute" || attribute.name !== "class") return null;
  if (typeof attribute.value === "string") return attribute.value;
  if (!Array.isArray(attribute.value)) return "";
  return attribute.value
      .map((part) => (part.type === "Text" ? (part.data ?? "") : " "))
      .join("");
}

function expressionSource(source: string, expression: AstNode | undefined): string {
  if (
    expression &&
    typeof expression.start === "number" &&
    typeof expression.end === "number"
  ) {
    return source.slice(expression.start, expression.end).trim();
  }
  return "";
}

interface DirectiveGroup {
  background: Set<string>;
  roleLabel: Set<string>;
  btnOrFixedLabel: boolean;
  line: number;
}

/**
 * Groups class: directives on one element by their condition expression.
 * Returns `null` for a node without directives so callers can skip it.
 */
function directiveGroups(
    node: AstNode,
    source: string,
): Map<string, DirectiveGroup> | null {
  const groups = new Map<string, DirectiveGroup>();
  for (const attribute of node.attributes ?? []) {
    if (attribute.type !== "ClassDirective") continue;
    const condition = expressionSource(source, attribute.expression);
    if (!condition) continue;
    const className = attribute.name ?? "";
    let group = groups.get(condition);
    if (!group) {
      group = {
        background: new Set(),
        roleLabel: new Set(),
        btnOrFixedLabel: false,
        line: lineOf(source, attribute.start ?? 0),
      };
      groups.set(condition, group);
    }
    const background = BACKGROUND_FILL.exec(className);
    if (background) group.background.add(background[1]);
    const label = ROLE_LABEL.exec(className);
    if (label) group.roleLabel.add(label[1]);
    if (BTN_LABEL.test(className) || FIXED_INK.test(className)) {
      group.btnOrFixedLabel = true;
    }
  }
  return groups.size > 0 ? groups : null;
}

/**
 * Component sites that paint a failing semantic fill directly with its
 * semantic label, or a CSS rule with that fill and any explicit text colour.
 */
export function rawSemanticPairSites(
    path: string,
    source: string,
    roles: Iterable<string>,
): string[] {
  const roleSet = new Set(roles);
  if (roleSet.size === 0 || !POSSIBLE_FILL.test(source)) return [];
  const found = new Set<string>();

  if (!path.endsWith(".css")) {
    const ast = parseSvelte(source);
    visit(ast.fragment, (node) => {
      if (!Array.isArray(node.attributes)) return;
      for (const attribute of node.attributes) {
        const text = staticClassText(attribute);
        if (text === null) continue;
        const line = lineOf(source, attribute.start ?? node.start ?? 0);
        const tokens = classTokens(text);
        const fills = tokens
            .map((token) => BACKGROUND_FILL.exec(token)?.[1])
            .filter((role): role is string => !!role && roleSet.has(role));
        const labels = tokens
            .map((token) => ROLE_LABEL.exec(token)?.[1])
            .filter((role): role is string => !!role && roleSet.has(role));
        for (const role of fills) {
          if (labels.includes(role)) {
            found.add(`${path}:${line} ${role} utility pair`);
          }
        }
      }
      for (const [condition, group] of directiveGroups(node, source) ?? []) {
        for (const role of group.background) {
          if (roleSet.has(role) && group.roleLabel.has(role)) {
            found.add(`${path}:${group.line} ${role} class: {${condition}}`);
          }
        }
      }
    });

    for (const rule of rulesFromSvelte(ast, source)) {
      const background =
          rule.declarations.find((d) => d.property === "background-color")?.value ??
          rule.declarations.find((d) => d.property === "background")?.value ??
          "";
      const colour =
          rule.declarations.find((d) => d.property === "color")?.value ?? "";
      for (const role of roleSet) {
        if (background === `var(--${role}-color)` && colour !== "") {
          found.add(`${path} ${rule.selector} ${role} rule pair`);
        }
      }
    }
  } else {
    for (const rule of rulesFromCss(source)) {
      const background =
          rule.declarations.find((d) => d.property === "background-color")?.value ??
          rule.declarations.find((d) => d.property === "background")?.value ??
          "";
      const colour =
          rule.declarations.find((d) => d.property === "color")?.value ?? "";
      for (const role of roleSet) {
        if (background === `var(--${role}-color)` && colour !== "") {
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
    !POSSIBLE_FILL.test(source) ||
    !POSSIBLE_FIXED_OR_ROLE_LABEL.test(source)
  ) {
    return [];
  }
  const found = new Set<string>();
  const isFill = (token: string) => {
    const role = BACKGROUND_FILL.exec(token)?.[1];
    return role !== undefined && SEMANTIC_ROLES.has(role);
  };
  const isLabel = (token: string) => BTN_LABEL.test(token) || FIXED_INK.test(token);

  const scanClass = (text: string, line: number): void => {
    const tokens = classTokens(text);
    if (tokens.some(isFill) && tokens.some(isLabel)) {
      found.add(`${path}:${line} fill/ink utility pair`);
    }
  };

  if (path.endsWith(".css")) {
    for (const rule of rulesFromCss(source)) {
      const background = rule.declarations.find(
          (d) => d.property === "background" || d.property === "background-color",
      )?.value;
      const colour = rule.declarations.find((d) => d.property === "color")?.value;
      if (
        background &&
        SEMANTIC_FILL_IN_VALUE.test(background) &&
        colour &&
        (BTN_LABEL_IN_VALUE.test(colour) || FIXED_INK_IN_VALUE.test(colour))
      ) {
        found.add(`${path} ${rule.selector}`);
      }
    }
    return [...found].sort();
  }

  const ast = parseSvelte(source);
  visit(ast.fragment, (node) => {
    if (!Array.isArray(node.attributes)) return;
    for (const attribute of node.attributes) {
      const text = staticClassText(attribute);
      if (text !== null) {
        scanClass(text, lineOf(source, attribute.start ?? node.start ?? 0));
      }
    }
    for (const [condition, group] of directiveGroups(node, source) ?? []) {
      if (group.background.size > 0 && group.btnOrFixedLabel) {
        found.add(`${path}: class: {${condition}}`);
      }
    }
  });

  for (const rule of rulesFromSvelte(ast, source)) {
    const background = rule.declarations.find(
        (d) => d.property === "background" || d.property === "background-color",
    )?.value;
    const colour = rule.declarations.find((d) => d.property === "color")?.value;
    if (
      background &&
      SEMANTIC_FILL_IN_VALUE.test(background) &&
      colour &&
      (BTN_LABEL_IN_VALUE.test(colour) || FIXED_INK_IN_VALUE.test(colour))
    ) {
      found.add(`${path} ${rule.selector}`);
    }
  }
  return [...found].sort();
}

const FOCUS_RING_TOKEN =
  /(?:peer-|group-)?focus(?:-visible|-within)?:(?:ring|outline|border)-\[var\(--accent-color\)\]/;
const TINT_FILL = /^(?:[\w-]+:)*!?bg-\[var\(--([\w-]+)-color\)\]\/\d+$/;
const TINT_LABEL = /^(?:[\w-]+:)*!?text-\[var\(--([\w-]+)-color\)\]$/;

/**
 * Focus indicators that bypass the gated `--focus-ring-color` token and paint
 * the raw accent instead. A focus outline, ring or border using an accent that
 * misses 3:1 on a surface disappears for that theme; the token exists so the
 * palette can repair it in one place.
 */
export function focusIndicatorSites(path: string, source: string): string[] {
  const found = new Set<string>();
  const needsFocus = /:focus/.test(source) && source.includes("--accent-color");
  const needsUtility =
    source.includes("focus") &&
    source.includes("--accent-color") &&
    /focus[^"'\n]*--accent-color/.test(source);
  if (!needsFocus && !needsUtility) return [];

  if (path.endsWith(".css")) {
    for (const rule of rulesFromCss(source)) {
      if (!/:focus/.test(rule.selector)) continue;
      for (const declaration of rule.declarations) {
        const ringProperty =
            declaration.property === "border-color" ||
            declaration.property === "box-shadow" ||
            declaration.property.startsWith("outline");
        if (ringProperty && declaration.value.includes("var(--accent-color)")) {
          found.add(`${path} ${rule.selector} ${declaration.property}`);
        }
      }
    }
    return [...found].sort();
  }

  const ast = parseSvelte(source);
  visit(ast.fragment, (node) => {
    if (!Array.isArray(node.attributes)) return;
    for (const attribute of node.attributes) {
      const text =
          attribute.type === "ClassDirective"
              ? (attribute.name ?? "")
              : staticClassText(attribute);
      if (text === null) continue;
      for (const token of classTokens(text)) {
        if (FOCUS_RING_TOKEN.test(token)) {
          found.add(
              `${path}:${lineOf(source, attribute.start ?? node.start ?? 0)} ${token}`,
          );
        }
      }
    }
  });
  for (const rule of rulesFromSvelte(ast, source)) {
    if (!/:focus/.test(rule.selector)) continue;
    for (const declaration of rule.declarations) {
      const ringProperty =
          declaration.property === "border-color" ||
          declaration.property === "box-shadow" ||
          declaration.property.startsWith("outline");
      if (ringProperty && declaration.value.includes("var(--accent-color)")) {
        found.add(`${path} ${rule.selector} ${declaration.property}`);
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
  if (!/bg-\[var\(--[\w-]+-color\)\]\//.test(source)) return [];
  const found = new Set<string>();
  const ast = parseSvelte(source);
  visit(ast.fragment, (node) => {
    if (!Array.isArray(node.attributes)) return;
    for (const attribute of node.attributes) {
      const text = staticClassText(attribute);
      if (text === null) continue;
      const tokens = classTokens(text);
      const tints = tokens
          .map((token) => TINT_FILL.exec(token)?.[1])
          .filter((role): role is string => !!role);
      const labels = new Set(
          tokens
              .map((token) => TINT_LABEL.exec(token)?.[1])
              .filter((role): role is string => !!role),
      );
      for (const role of tints) {
        if (labels.has(role)) {
          found.add(
              `${path}:${lineOf(source, attribute.start ?? node.start ?? 0)} ${role} tint pair`,
          );
        }
      }
    }
    const groups = new Map<string, { tints: Set<string>; labels: Set<string> }>();
    for (const attribute of node.attributes) {
      if (attribute.type !== "ClassDirective") continue;
      const condition = expressionSource(source, attribute.expression);
      if (!condition) continue;
      const className = attribute.name ?? "";
      const tint = TINT_FILL.exec(className)?.[1];
      const label = TINT_LABEL.exec(className)?.[1];
      if (!tint && !label) continue;
      let group = groups.get(condition);
      if (!group) {
        group = { tints: new Set(), labels: new Set() };
        groups.set(condition, group);
      }
      if (tint) group.tints.add(tint);
      if (label) group.labels.add(label);
    }
    for (const [condition, group] of groups) {
      for (const role of group.tints) {
        if (group.labels.has(role)) {
          found.add(`${path} ${role} class: {${condition}} tint pair`);
        }
      }
    }
  });
  return [...found].sort();
}
