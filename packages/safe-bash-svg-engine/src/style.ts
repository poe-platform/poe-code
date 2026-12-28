import parse from "css-tree/parser";
import generate from "css-tree/generator";
import { ident } from "css-tree/utils";
import { lexer } from "css-tree";
import type { CssNode, Declaration } from "css-tree";
import { length } from "./length.js";
import type { XmlElement } from "@poe-code/xml-ast";

export const attributes = (node: XmlElement): Record<string, string> => Object.fromEntries(node.attributes.map(a => [a.localName, a.value]));
const inheritedProperties = ["color", "fill", "stroke", "stroke-width", "fill-rule", "font-size", "font-family", "font-weight", "font-style", "text-anchor", "visibility", "stroke-dasharray", "stroke-dashoffset", "stroke-linecap", "stroke-linejoin", "stroke-miterlimit", "letter-spacing", "word-spacing", "dominant-baseline", "space"];
export function inheritedStyle(style: Record<string, string>): Record<string, string> {
  return Object.fromEntries(inheritedProperties.filter(key => style[key] !== undefined).map(key => [key, style[key]!]));
}

export function svgStyles(root: XmlElement, stylesheet?: string): (node: XmlElement, inherited: Record<string, string>) => Record<string, string> {
  const parents = new Map<XmlElement, XmlElement>();
  const rules: { selector: CssNode[]; specificity: number[]; declarations: Declaration[]; user: boolean }[] = [];
  const declarations = (nodes: CssNode[]) => nodes.filter((node): node is Declaration => node.type === "Declaration");
  const collectRules = (source: string, user: boolean) => {
    const sheet = parse(source);
    if (sheet.type === "StyleSheet") for (const rule of sheet.children) {
      if (rule.type !== "Rule" || rule.prelude.type !== "SelectorList") throw new SyntaxError("Unsupported SVG CSS rule");
      for (const selector of rule.prelude.children) {
        if (selector.type !== "Selector") continue;
        const parts = selector.children.toArray();
        const specificity = [0, 0, 0];
        for (const part of parts) {
          if (part.type === "IdSelector") specificity[0]!++;
          else if (part.type === "ClassSelector") specificity[1]!++;
          else if (part.type === "TypeSelector") { if (part.name !== "*") specificity[2]!++; }
          else if (part.type !== "Combinator" || ![" ", ">"].includes(part.name)) throw new SyntaxError("Unsupported SVG CSS selector");
        }
        rules.push({ selector: parts, specificity, declarations: declarations(rule.block.children.toArray()), user });
      }
    }
  };
  const collect = (node: XmlElement) => {
    if (node.localName === "style") collectRules(node.text, false);
    for (const child of node.children) { parents.set(child, node); collect(child); }
  };
  collect(root);
  if (stylesheet !== undefined) collectRules(stylesheet, true);
  const matches = (node: XmlElement | undefined, parts: CssNode[], end = parts.length - 1): boolean => {
    if (!node) return false;
    const a = attributes(node);
    for (let i = end; i >= 0; i--) {
      const part = parts[i]!;
      if (part.type === "Combinator") {
        let parent = parents.get(node);
        if (part.name === ">") return matches(parent, parts, i - 1);
        while (parent) { if (matches(parent, parts, i - 1)) return true; parent = parents.get(parent); }
        return false;
      }
      if (part.type === "TypeSelector" && part.name !== "*" && ident.decode(part.name) !== node.localName) return false;
      if (part.type === "IdSelector" && ident.decode(part.name) !== a.id) return false;
      if (part.type === "ClassSelector" && !(a.class ?? "").split(/\s+/u).includes(ident.decode(part.name))) return false;
    }
    return true;
  };
  return (node, inherited) => {
    const own = attributes(node);
    // Invalid paint declarations never replace inherited or lower-ranked paint.
    for (const property of ["fill", "stroke", "color"]) {
      if (own[property] !== undefined && !lexer.matchProperty(property, own[property]).matched) delete own[property];
    }
    const result = { ...inherited, ...own };
    const winners = new Map<string, { rank: number[]; value: string }>();
    const apply = (entries: Declaration[], specificity: number[], user = false) => {
      for (const entry of entries) {
        const property = entry.property.startsWith("--") ? entry.property : entry.property.replace(/[A-Z]/g, character => character.toLowerCase());
        if (["fill", "stroke", "color"].includes(property) && !lexer.matchProperty(property, entry.value).matched) continue;
        // Normal author declarations win; important declarations reverse origin order.
        const rank = [Number(entry.important), Number(entry.important ? user : !user), ...specificity];
        const previous = winners.get(property);
        const comparison = previous ? rank.findIndex((value, i) => value !== previous.rank[i]) : -1;
        if (!previous || comparison === -1 || rank[comparison]! > previous.rank[comparison]!) winners.set(property, { rank, value: generate(entry.value) });
      }
    };
    for (const rule of rules) if (matches(node, rule.selector)) apply(rule.declarations, [0, ...rule.specificity], rule.user);
    if (own.style) {
      const inline = parse(own.style, { context: "declarationList" });
      if (inline.type === "DeclarationList") apply(declarations(inline.children.toArray()), [1, 0, 0, 0]);
    }
    for (const [name, winner] of winners) result[name] = winner.value;
    // CSS keywords ignore case and surrounding whitespace; XML identifiers do not.
    for (const [name, value] of Object.entries(result)) {
      const keyword = value.trim().toLowerCase();
      if (keyword === "inherit" && (lexer.getProperty(name) || name.startsWith("--"))
        || keyword === "unset" && (name === "fill" || name === "stroke")) {
        if (inherited[name] === undefined) delete result[name]; else result[name] = inherited[name]!;
      }
    }
    if (result.fill?.trim().toLowerCase() === "initial") result.fill = "black";
    if (result.stroke?.trim().toLowerCase() === "initial") result.stroke = "none";
    const size = result["font-size"];
    if (size) {
      const parent = length(inherited["font-size"], 16);
      if (size.endsWith("%")) result["font-size"] = String(length(size.slice(0, -1), 100) * parent / 100);
      else if (size.endsWith("em")) result["font-size"] = String(length(size.slice(0, -2), 1) * parent);
      else if (size.endsWith("ex")) result["font-size"] = String(length(size.slice(0, -2), 1) * parent / 2);
    }
    return result;
  };
}

export function validateStyle(a: Record<string, string>): void {
    for (const key of ["clip-path", "mask", "filter", "marker-start", "marker-mid", "marker-end"]) {
      if (a[key] && a[key] !== "none") throw new SyntaxError(`Unsupported SVG ${key}`);
    }
    for (const key of ["opacity", "fill-opacity", "stroke-opacity"]) {
      if (a[key] !== undefined && Number(a[key]) !== 1) throw new SyntaxError(`Unsupported SVG ${key}`);
    }
}
