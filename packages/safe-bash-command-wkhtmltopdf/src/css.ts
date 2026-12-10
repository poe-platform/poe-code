import parse from "css-tree/parser";
import generate from "css-tree/generator";
import { ident } from "css-tree/utils";
import type { CssNode, Declaration } from "css-tree";
import type { DefaultTreeAdapterMap } from "parse5";
import { WkhtmltopdfError } from "./errors.js";

type Element = DefaultTreeAdapterMap["element"];
type Node = DefaultTreeAdapterMap["node"];
type Specificity = [number, number, number, number];
interface Rule {
  selector: CssNode[];
  specificity: Specificity;
  declarations: Declaration[];
}

export interface CssBox {
  position: "static" | "relative" | "absolute";
  top?: number;
  left?: number;
  width?: number;
  height?: number;
  margin: number[];
  padding: number[];
  breakBefore: boolean;
  breakAfter: boolean;
}

function unsupported(detail: string): never {
  throw new WkhtmltopdfError("UNSUPPORTED_CAPABILITY", `Unsupported CSS in pdf-ast-static: ${detail}`);
}

function attribute(element: Element, name: string): string {
  return element.attrs.find(attr => attr.name === name)?.value ?? "";
}

function greaterOrEqual(a: Specificity, b: Specificity): boolean {
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i]! > b[i]!;
  }
  return true;
}

function matches(element: Element, selector: CssNode[], index = selector.length - 1): boolean {
  for (; index >= 0; index--) {
    const part = selector[index]!;
    if (part.type === "Combinator") {
      let parent = element.parentNode;
      while (parent && "tagName" in parent) {
        if (matches(parent, selector, index - 1)) return true;
        if (part.name === ">") return false;
        parent = parent.parentNode;
      }
      return false;
    }
    const name = "name" in part && typeof part.name === "string" ? ident.decode(part.name) : "";
    if (part.type === "TypeSelector" && name !== "*" && name.toLowerCase() !== element.tagName) return false;
    if (part.type === "IdSelector" && name !== attribute(element, "id")) return false;
    if (part.type === "ClassSelector" && !attribute(element, "class").split(/\s+/).includes(name)) return false;
  }
  return true;
}

function points(node: CssNode): number {
  if (node.type === "Number" && Number(node.value) === 0) return 0;
  if (node.type === "Dimension") {
    const factor: Record<string, number> = { pt: 1, px: 0.75, in: 72, cm: 72 / 2.54, mm: 72 / 25.4, pc: 12 };
    const result = Number(node.value) * (factor[node.unit.toLowerCase()] ?? NaN);
    if (Number.isFinite(result)) return result;
  }
  return unsupported(generate(node));
}

/** Parse declarations and selectors once; retain the cascade's winning longhands. */
export function* collectCss(document: Node, signal: AbortSignal): Generator<void, (element: Element) => Generator<void, CssBox | undefined>> {
  const rules: Rule[] = [];
  const pending = [document];
  while (pending.length) {
    signal.throwIfAborted();
    yield;
    const node = pending.pop()!;
    if ("tagName" in node && node.tagName === "link" && attribute(node, "rel").toLowerCase().split(/\s+/).includes("stylesheet")) {
      unsupported("external stylesheet");
    }
    if (node.nodeName === "style" && "childNodes" in node) {
      if ("tagName" in node) {
        const media = attribute(node, "media").trim().toLowerCase();
        if (media && media !== "all" && media !== "print") unsupported(`style media=${media}`);
      }
      const css = node.childNodes.map(child => "value" in child ? child.value : "").join("");
      const ast = parse(css);
      if (ast.type !== "StyleSheet") continue;
      for (const rule of ast.children) {
        yield;
        if (rule.type === "Atrule") unsupported(`@${rule.name}`);
        if (rule.type !== "Rule") continue;
        if (rule.prelude.type !== "SelectorList") unsupported(generate(rule.prelude));
        for (const selector of rule.prelude.children) {
          if (selector.type !== "Selector") unsupported(generate(selector));
          const parts = selector.children.toArray();
          const specificity: Specificity = [0, 0, 0, 0];
          for (const part of parts) {
            if (part.type === "IdSelector") specificity[1]++;
            else if (part.type === "ClassSelector") specificity[2]++;
            else if (part.type === "TypeSelector" && !part.name.includes("|")) specificity[3] += part.name === "*" ? 0 : 1;
            else if (part.type !== "Combinator" || (part.name !== " " && part.name !== ">")) unsupported(generate(selector));
          }
          rules.push({ selector: parts, specificity, declarations: rule.block.children.toArray().filter((entry): entry is Declaration => entry.type === "Declaration") });
        }
      }
    }
    // Template contents and scripts never contribute styles.
    if ("childNodes" in node && node.nodeName !== "template" && node.nodeName !== "script") pending.push(...node.childNodes.slice().reverse());
  }
  return function* (element) {
    const winning = new Map<string, { value: CssNode[]; important: boolean; specificity: Specificity }>();
    const apply = (declarations: Declaration[], specificity: Specificity) => {
      for (const declaration of declarations) {
        const property = ident.decode(declaration.property).toLowerCase();
        if (declaration.value.type !== "Value") unsupported(`${property}: ${generate(declaration.value)}`);
        const values = declaration.value.children.toArray();
        const important = Boolean(declaration.important);
        const put = (name: string, value: CssNode[]) => {
          const previous = winning.get(name);
          if (!previous || (important !== previous.important ? important : greaterOrEqual(specificity, previous.specificity))) {
            winning.set(name, { value, important, specificity });
          }
        };
        if (property === "margin" || property === "padding") {
          if (!values.length || values.length > 4) unsupported(generate(declaration));
          const [top, right = top, bottom = top, left = right] = values;
          for (const [index, side] of ["top", "right", "bottom", "left"].entries()) put(`${property}-${side}`, [[top!, right!, bottom!, left!][index]!]);
        } else put(property, values);
      }
    };
    for (const rule of rules) {
      signal.throwIfAborted();
      yield;
      if (matches(element, rule.selector)) apply(rule.declarations, rule.specificity);
    }
    const inline = attribute(element, "style");
    if (inline) {
      const ast = parse(inline, { context: "declarationList" });
      if (ast.type === "DeclarationList") apply(ast.children.toArray().filter((entry): entry is Declaration => entry.type === "Declaration"), [1, 0, 0, 0]);
    }
    const box: CssBox = { position: "static", margin: [0, 0, 0, 0], padding: [0, 0, 0, 0], breakBefore: false, breakAfter: false };
    let hasBox = false;
    for (const [property, { value }] of winning) {
      const keyword = value.length === 1 && value[0]!.type === "Identifier" ? ident.decode(value[0]!.name).toLowerCase() : "";
      if (property === "position") {
        if (keyword !== "static" && keyword !== "relative" && keyword !== "absolute") unsupported(`position: ${keyword}`);
        box.position = keyword;
      } else if (["top", "left", "width", "height"].includes(property)) {
        if (keyword === "auto") continue;
        if (value.length !== 1) unsupported(property);
        const length = points(value[0]!);
        if ((property === "width" || property === "height") && length < 0) unsupported(property);
        box[property as "top" | "left" | "width" | "height"] = length;
      } else if (property.startsWith("margin-") || property.startsWith("padding-")) {
        const [family, side] = property.split("-");
        const index = ["top", "right", "bottom", "left"].indexOf(side!);
        if (index < 0 || property !== `${family}-${side}` || value.length !== 1) unsupported(property);
        const length = points(value[0]!);
        if (family === "padding" && length < 0) unsupported(property);
        box[family as "margin" | "padding"][index] = length;
      } else if (property === "page-break-before" || property === "page-break-after") {
        if (keyword !== "always" && keyword !== "auto") unsupported(`${property}: ${keyword}`);
        box[property === "page-break-before" ? "breakBefore" : "breakAfter"] = keyword === "always";
      } else if (property === "display") {
        if (keyword !== "block") unsupported(`display: ${keyword}`);
      } else unsupported(property);
      hasBox = true;
    }
    return hasBox ? box : undefined;
  };
}
