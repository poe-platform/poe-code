import { cosArray, cosDict, cosNumber, cosString, dictGet, dictSet, type PdfCosDict, type PdfCosNode, type PdfCosRef } from "../ast.js";
import { parseContentOperators } from "../content/operator-parser.js";
import type { ParsedCosDocument } from "../cos/parser.js";
import { serializeCosNodeBytes } from "../cos/writer.js";
import { inherited } from "./default-appearance.js";

export function scaleAnnotationStyles(cos: ParsedCosDocument, annotation: PdfCosDict, x: number, y: number): void {
  const subtype = cos.resolve(dictGet(annotation, "Subtype"));
  if (subtype?.kind === "name" && (subtype.decoded === "Widget" || subtype.decoded === "FreeText")) {
    const defaults = inherited(annotation, "DA");
    let step = defaults.next();
    while (!step.done) step = defaults.next(cos.resolve(step.value));
    const catalog = cos.resolveDict(cos.rootRef);
    const form = catalog && subtype.decoded === "Widget" ? cos.resolveDict(dictGet(catalog, "AcroForm")) : undefined;
    const appearance = step.value ?? (form && cos.resolve(dictGet(form, "DA")));
    if (appearance?.kind === "string") {
      // Replace only Tf's numeric operand; names, colors and comments remain byte-exact.
      cos.memory?.retain(appearance.bytes.length * 32);
      const replacements: { start: number; end: number; bytes: Uint8Array }[] = [];
      for (const { operator, operands } of parseContentOperators(appearance.bytes)) {
        const size = operands[1];
        if (operator === "Tf" && operands[0]?.kind === "name" && size?.kind === "number" && size.value !== 0 && size.span) {
          replacements.push({ ...size.span, bytes: serializeCosNodeBytes(cosNumber(size.value * Math.abs(y))) });
        }
      }
      if (replacements.length) {
        const bytes = new Uint8Array(appearance.bytes.length + replacements.reduce((sum, item) => sum + item.bytes.length - (item.end - item.start), 0));
        let from = 0, to = 0;
        for (const item of replacements) {
          bytes.set(appearance.bytes.subarray(from, item.start), to); to += item.start - from;
          bytes.set(item.bytes, to); to += item.bytes.length; from = item.end;
        }
        bytes.set(appearance.bytes.subarray(from), to);
        dictSet(annotation, "DA", cosString(bytes));
      }
    }
  }

  // A PDF border has one width: use the area-preserving scale for unequal axes.
  const widthFactor = Math.sqrt(Math.abs(x * y));
  const scaledNumber = (node: PdfCosNode, factor: number): PdfCosNode => {
    const value = cos.resolve(node);
    return value?.kind === "number" ? cosNumber(value.value * factor) : node;
  };
  const scaledDash = (node: PdfCosNode): PdfCosNode => {
    const array = cos.resolveArray(node);
    if (!array) return node;
    cos.memory?.retain(64 + array.items.length * 192);
    return cosArray(array.items.map(item => scaledNumber(item, widthFactor)));
  };
  const style = cos.resolveDict(dictGet(annotation, "BS"));
  if (style) {
    cos.memory?.retain(256 + style.entries.length * 192);
    const copy = cosDict(Object.fromEntries(style.entries.map(entry => [entry.key.decoded, entry.value])));
    dictSet(copy, "W", scaledNumber(dictGet(style, "W") ?? cosNumber(1), widthFactor));
    const borderStyle = cos.resolve(dictGet(style, "S"));
    const dash = dictGet(style, "D") ?? (borderStyle?.kind === "name" && borderStyle.decoded === "D" ? cosArray([cosNumber(3)]) : undefined);
    if (dash) dictSet(copy, "D", scaledDash(dash));
    dictSet(annotation, "BS", copy);
  }
  const border = cos.resolveArray(dictGet(annotation, "Border"));
  if (border && border.items.length >= 3) {
    cos.memory?.retain(64 + border.items.length * 192);
    dictSet(annotation, "Border", cosArray(border.items.map((item, index) => index === 3
      ? scaledDash(item) : scaledNumber(item, index === 0 ? Math.abs(x) : index === 1 ? Math.abs(y) : widthFactor))));
  } else if (!style && !border) {
    dictSet(annotation, "Border", cosArray([cosNumber(0), cosNumber(0), cosNumber(widthFactor)]));
  }
}

export function scalePageDestinations(cos: ParsedCosDocument, page: PdfCosRef, x: number, y: number): void {
  const scaled = new Map<PdfCosNode, PdfCosNode>();
  const destination = (node: PdfCosNode): PdfCosNode => {
    const value = cos.resolve(node);
    if (!value) return node;
    const previous = scaled.get(value);
    if (previous) return previous;
    if (value.kind === "dict") {
      const array = dictGet(value, "D");
      if (!array || !cos.resolveArray(array)) return node;
      const result = destination(array);
      if (result === array) return node;
      cos.memory?.retain(256 + value.entries.length * 192);
      const copy = cosDict(Object.fromEntries(value.entries.map(entry => [entry.key.decoded, entry.key.decoded === "D" ? result : entry.value])));
      scaled.set(value, copy); scaled.set(copy, copy);
      return copy;
    }
    if (value.kind !== "array") return node;
    const target = value.items[0], view = cos.resolve(value.items[1]);
    if (target?.kind !== "ref" || target.objectNumber !== page.objectNumber || target.generationNumber !== page.generationNumber || view?.kind !== "name") return node;
    const axes = view.decoded === "XYZ" ? [x, y]
      : view.decoded === "FitR" ? [x, y, x, y]
      : view.decoded === "FitH" || view.decoded === "FitBH" ? [y]
      : view.decoded === "FitV" || view.decoded === "FitBV" ? [x] : [];
    if (!axes.length) return node;
    cos.memory?.retain(64 + value.items.length * 192);
    const copy = cosArray(value.items.map((item, index) => {
      const factor = axes[index - 2], number = cos.resolve(item);
      return factor !== undefined && number?.kind === "number" ? cosNumber(number.value * factor) : item;
    }));
    // Copies leave shared remote destinations intact and prevent repeated transforms.
    scaled.set(value, copy); scaled.set(copy, copy);
    return copy;
  };
  const catalog = cos.resolveDict(cos.rootRef);
  if (!catalog) return;
  const legacy = cos.resolveDict(dictGet(catalog, "Dests"));
  if (legacy) for (const entry of [...legacy.entries]) dictSet(legacy, entry.key.decoded, destination(entry.value));
  const names = cos.resolveDict(dictGet(catalog, "Names"));
  const tree = names && dictGet(names, "Dests");
  const trees = tree ? [tree] : [], seenTrees = new Set<PdfCosDict>();
  while (trees.length) {
    const branch = cos.resolveDict(trees.pop());
    if (!branch || seenTrees.has(branch)) continue;
    seenTrees.add(branch);
    const pairs = cos.resolveArray(dictGet(branch, "Names"));
    if (pairs) for (let index = 1; index < pairs.items.length; index += 2) pairs.items[index] = destination(pairs.items[index]!);
    const kids = cos.resolveArray(dictGet(branch, "Kids"));
    if (kids) for (const child of kids.items) trees.push(child);
  }
  // Walk reachable dictionaries for links, outlines, chained and additional actions.
  const pending: PdfCosNode[] = [catalog], visited = new Set<PdfCosNode>();
  while (pending.length) {
    const node = cos.resolve(pending.pop());
    if (!node || visited.has(node) || (node.kind !== "dict" && node.kind !== "array")) continue;
    cos.memory?.retain(64);
    visited.add(node);
    if (node.kind === "array") { for (const item of node.items) pending.push(item); continue; }
    const action = cos.resolve(dictGet(node, "S"));
    for (const key of ["Dest", ...(action?.kind === "name" && action.decoded === "GoTo" ? ["D"] : []), ...(node === catalog ? ["OpenAction"] : [])]) {
      const value = dictGet(node, key);
      if (value && (key !== "OpenAction" || cos.resolve(value)?.kind === "array")) dictSet(node, key, destination(value));
    }
    for (const entry of node.entries) pending.push(entry.value);
  }
}
