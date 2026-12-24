import parse from "css-tree/parser";
import generate from "css-tree/generator";
import { ident } from "css-tree/utils";
import type { CssNode, Declaration } from "css-tree";
import type { DefaultTreeAdapterMap } from "parse5";
import type { PdfRgbColor } from "@poe-code/pdf-ast";
import { WkhtmltopdfError } from "./errors.js";
import { PAGE_SIZES_PT } from "./page-sizes.js";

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

export interface CssTextStyle {
  fontSize?: number;
  color?: PdfRgbColor;
}

export interface CssStyle extends CssTextStyle {
  box?: CssBox;
}

export interface CssPage {
  size?: readonly [number, number] | "portrait" | "landscape";
  marginTop?: number;
  marginRight?: number;
  marginBottom?: number;
  marginLeft?: number;
}

// CSS basic named colors, plus the commonly used orange and rebeccapurple.
const namedColors: Record<string, string> = {
  black: "000000", silver: "c0c0c0", gray: "808080", grey: "808080", white: "ffffff",
  maroon: "800000", red: "ff0000", purple: "800080", fuchsia: "ff00ff", green: "008000",
  lime: "00ff00", olive: "808000", yellow: "ffff00", navy: "000080", blue: "0000ff",
  teal: "008080", aqua: "00ffff", cyan: "00ffff", magenta: "ff00ff", orange: "ffa500",
  rebeccapurple: "663399",
};

function textColor(node: CssNode): PdfRgbColor {
  let hex = node.type === "Hash" ? node.value : node.type === "Identifier" ? namedColors[ident.decode(node.name).toLowerCase()] : undefined;
  if (hex && (hex.length === 3 || hex.length === 6) && [...hex.toLowerCase()].every(c => "0123456789abcdef".includes(c))) {
    if (hex.length === 3) hex = [...hex].map(c => c + c).join("");
    return { r: parseInt(hex.slice(0, 2), 16) / 255, g: parseInt(hex.slice(2, 4), 16) / 255, b: parseInt(hex.slice(4, 6), 16) / 255 };
  }
  if (node.type === "Function" && ident.decode(node.name).toLowerCase() === "rgb") {
    const parts = node.children.toArray();
    const comma = parts.length === 5 && parts[1]!.type === "Operator" && parts[1]!.value === "," && parts[3]!.type === "Operator" && parts[3]!.value === ",";
    const channels = comma ? [parts[0]!, parts[2]!, parts[4]!] : parts;
    if (channels.length === 3 && channels.every(c => c.type === "Number" || c.type === "Percentage")
      && (!comma || channels.every(c => c.type === channels[0]!.type))) {
      const values = channels.map(c => {
        if (c.type !== "Number" && c.type !== "Percentage") return unsupported(generate(node));
        const number = Number(c.value) / (c.type === "Percentage" ? 100 : 255);
        if (!Number.isFinite(number)) unsupported(generate(node));
        return Math.min(1, Math.max(0, number));
      });
      return { r: values[0]!, g: values[1]!, b: values[2]! };
    }
  }
  return unsupported(`color: ${generate(node)}`);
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
      if (part.name === "+") {
        const siblings = element.parentNode?.childNodes ?? [];
        for (let previous = siblings.indexOf(element) - 1; previous >= 0; previous--) {
          const sibling = siblings[previous]!;
          if ("tagName" in sibling) return matches(sibling, selector, index - 1);
        }
        return false;
      }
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
    if (part.type === "PseudoClassSelector" && element.parentNode?.childNodes.find(child => "tagName" in child) !== element) return false;
  }
  return true;
}

function points(node: CssNode, viewport?: readonly [number, number]): number {
  if (node.type === "Number" && Number(node.value) === 0) return 0;
  if (node.type === "Dimension") {
    const factor: Record<string, number> = { pt: 1, px: 0.75, in: 72, cm: 72 / 2.54, mm: 72 / 25.4, pc: 12 };
    if (viewport) {
      factor.vw = viewport[0] / 100;
      factor.vh = viewport[1] / 100;
      factor.vmin = Math.min(...viewport) / 100;
      factor.vmax = Math.max(...viewport) / 100;
    }
    const result = Number(node.value) * (factor[node.unit.toLowerCase()] ?? NaN);
    if (Number.isFinite(result)) return result;
  }
  return unsupported(generate(node));
}

function* matchesMedia(list: CssNode, mediaType: "screen" | "print", signal: AbortSignal): Generator<void, boolean> {
  if (list.type !== "MediaQueryList" || list.children.isEmpty) unsupported(generate(list));
  let matches = false;
  for (const query of list.children) {
    yield;
    signal.throwIfAborted();
    if (query.type !== "MediaQuery" || !query.mediaType || query.condition) unsupported(generate(query));
    const type = ident.decode(query.mediaType).toLowerCase();
    const modifier = query.modifier?.toLowerCase();
    if (modifier && modifier !== "only" && modifier !== "not") unsupported(generate(query));
    const selected = type === "all" || type === mediaType;
    matches ||= modifier === "not" ? !selected : selected;
  }
  return matches;
}

/** Parse declarations and selectors once; retain the cascade's winning longhands. */
export function* collectCss(document: Node, signal: AbortSignal, mediaType: "screen" | "print", viewport?: readonly [number, number]): Generator<void, {
  page: CssPage;
  resolve: (element: Element) => Generator<void, CssStyle | undefined>;
}> {
  const rules: Rule[] = [];
  const page: CssPage = {};
  const pageImportant = new Map<keyof CssPage, boolean>();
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
        const media = attribute(node, "media").trim();
        if (media && !(yield* matchesMedia(parse(media, { context: "mediaQueryList" }), mediaType, signal))) continue;
      }
      const css = node.childNodes.map(child => "value" in child ? child.value : "").join("");
      const ast = parse(css);
      if (ast.type !== "StyleSheet") continue;
      const pendingRules = [ast.children[Symbol.iterator]()];
      while (pendingRules.length) {
        yield;
        signal.throwIfAborted();
        const next = pendingRules.at(-1)!.next();
        if (next.done) { pendingRules.pop(); continue; }
        const rule = next.value;
        if (rule.type === "Atrule") {
          if (ident.decode(rule.name).toLowerCase() === "media") {
            if (rule.prelude?.type !== "AtrulePrelude" || !rule.block || rule.prelude.children.size !== 1) unsupported(generate(rule));
            if (yield* matchesMedia(rule.prelude.children.first!, mediaType, signal)) pendingRules.push(rule.block.children[Symbol.iterator]());
            continue;
          }
          if (ident.decode(rule.name).toLowerCase() !== "page" || rule.prelude || !rule.block) unsupported(generate(rule));
          for (const declaration of rule.block.children) {
            signal.throwIfAborted();
            yield;
            if (declaration.type !== "Declaration" || declaration.value.type !== "Value") unsupported(generate(declaration));
            const property = ident.decode(declaration.property).toLowerCase();
            const values = declaration.value.children.toArray();
            const important = Boolean(declaration.important);
            if (property === "size") {
              let size: CssPage["size"];
              if (values.every(value => value.type === "Identifier")) {
                const names = values.map(value => ident.decode(value.name).toLowerCase());
                const orientation = names.find(name => name === "portrait" || name === "landscape");
                const paper = names.filter(name => name !== orientation);
                const namedSize = ["A3", "A4", "A5", "B4", "B5", "Letter", "Legal"]
                  .find(name => name.toLowerCase() === paper[0]);
                if (names.length === 1 && names[0] === "auto") size = undefined;
                else if (names.length === 1 && orientation) size = orientation;
                else if (namedSize && paper.length === 1 && names.length === (orientation ? 2 : 1)) {
                  const dimensions = PAGE_SIZES_PT[namedSize]!;
                  size = orientation === "landscape" ? [Math.max(...dimensions), Math.min(...dimensions)]
                    : orientation === "portrait" ? [Math.min(...dimensions), Math.max(...dimensions)] : dimensions;
                } else unsupported(generate(declaration));
              } else {
                if (values.length < 1 || values.length > 2) unsupported(generate(declaration));
                const width = points(values[0]!);
                const height = values.length === 2 ? points(values[1]!) : width;
                if (width <= 0 || height <= 0) unsupported(generate(declaration));
                size = [width, height];
              }
              if (!pageImportant.get("size") || important) {
                if (size === undefined) delete page.size;
                else page.size = size;
                pageImportant.set("size", important);
              }
            } else {
              const sides = ["margin-top", "margin-right", "margin-bottom", "margin-left"];
              if (property !== "margin" && !sides.includes(property)) unsupported(generate(declaration));
              if (!values.length || values.length > (property === "margin" ? 4 : 1)) unsupported(generate(declaration));
              const lengths = values.map(value => points(value));
              if (lengths.some(length => length < 0)) unsupported(generate(declaration));
              const [top, right = top, bottom = top, left = right] = lengths;
              for (const [i, key] of (["marginTop", "marginRight", "marginBottom", "marginLeft"] as const).entries()) {
                if (property !== "margin" && property !== sides[i]) continue;
                if (!pageImportant.get(key) || important) {
                  page[key] = property === "margin" ? [top, right, bottom, left][i]! : top!;
                  pageImportant.set(key, important);
                }
              }
            }
          }
          continue;
        }
        if (rule.type !== "Rule") continue;
        if (rule.prelude.type !== "SelectorList") unsupported(generate(rule.prelude));
        for (const selector of rule.prelude.children) {
          if (selector.type !== "Selector") unsupported(generate(selector));
          const parts = selector.children.toArray();
          const specificity: Specificity = [0, 0, 0, 0];
          for (const part of parts) {
            if (part.type === "IdSelector") specificity[1]++;
            else if (part.type === "ClassSelector") specificity[2]++;
            else if (part.type === "PseudoClassSelector" && ident.decode(part.name).toLowerCase() === "first-child" && part.children === null) specificity[2]++;
            else if (part.type === "TypeSelector" && !part.name.includes("|")) specificity[3] += part.name === "*" ? 0 : 1;
            else if (part.type !== "Combinator" || ![" ", ">", "+"].includes(part.name)) unsupported(generate(selector));
          }
          rules.push({ selector: parts, specificity, declarations: rule.block.children.toArray().filter((entry): entry is Declaration => entry.type === "Declaration") });
        }
      }
    }
    // Template contents and scripts never contribute styles.
    if ("childNodes" in node && node.nodeName !== "template" && node.nodeName !== "script") pending.push(...node.childNodes.slice().reverse());
  }
  return { page, resolve: function* (element) {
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
    const style: CssStyle = {};
    let hasBox = false;
    for (const [property, { value }] of winning) {
      const keyword = value.length === 1 && value[0]!.type === "Identifier" ? ident.decode(value[0]!.name).toLowerCase() : "";
      if (property === "font-size" || property === "color") {
        if (keyword === "inherit" || keyword === "unset" || (property === "color" && keyword === "currentcolor")) continue;
        if (value.length !== 1) unsupported(property);
        if (property === "font-size") {
          const size = points(value[0]!, viewport);
          if (size < 0) unsupported(property);
          style.fontSize = size;
        } else style.color = textColor(value[0]!);
        continue;
      }
      if (property === "position") {
        if (keyword !== "static" && keyword !== "relative" && keyword !== "absolute") unsupported(`position: ${keyword}`);
        box.position = keyword;
      } else if (["top", "left", "width", "height"].includes(property)) {
        if (keyword === "auto") continue;
        if (value.length !== 1) unsupported(property);
        const length = points(value[0]!, viewport);
        if ((property === "width" || property === "height") && length < 0) unsupported(property);
        box[property as "top" | "left" | "width" | "height"] = length;
      } else if (property.startsWith("margin-") || property.startsWith("padding-")) {
        const [family, side] = property.split("-");
        const index = ["top", "right", "bottom", "left"].indexOf(side!);
        if (index < 0 || property !== `${family}-${side}` || value.length !== 1) unsupported(property);
        const length = points(value[0]!, viewport);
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
    if (hasBox) style.box = box;
    return winning.size ? style : undefined;
  } };
}
