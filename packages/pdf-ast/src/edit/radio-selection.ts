import { decodePdfString, dictGet, type PdfCosDict, type PdfCosNode } from "../ast.js";

/** Opt entries correspond to Kids, not to numeric appearance names. During
 * regeneration retain the selected widget when siblings share an on-state. */
export function* radioSelectionSteps(field: PdfCosDict, value: string, filling: boolean): Generator<PdfCosNode | undefined, { state: string; index: number } | undefined, PdfCosNode | undefined> {
  const kids = yield dictGet(field, "Kids");
  if (kids?.kind !== "array" || value === "Off") return;
  const options = filling ? yield dictGet(field, "Opt") : undefined;
  if (options?.kind === "array") for (let index = 0; index < Math.min(options.items.length, kids.items.length); index++) {
    const option = yield options.items[index];
    if (option?.kind !== "string" || decodePdfString(option) !== value) continue;
    const widget = yield kids.items[index];
    const ap = yield widget?.kind === "dict" ? dictGet(widget, "AP") : undefined;
    const normal = yield ap?.kind === "dict" ? dictGet(ap, "N") : undefined;
    if (normal?.kind === "dict") for (const entry of normal.entries) {
      if (entry.key.decoded !== "Off") return { state: entry.key.decoded, index };
    }
  }
  let first: { state: string; index: number } | undefined;
  for (let index = 0; index < kids.items.length; index++) {
    const widget = yield kids.items[index];
    if (widget?.kind !== "dict") continue;
    const ap = yield dictGet(widget, "AP");
    const normal = yield ap?.kind === "dict" ? dictGet(ap, "N") : undefined;
    if (normal?.kind !== "dict" || dictGet(normal, value) === undefined) continue;
    const selection = { state: value, index };
    if (filling) return selection;
    first ??= selection;
    const saved = yield dictGet(widget, "AS");
    if (saved?.kind === "name" && saved.decoded === value) return selection;
  }
  return first;
}

/** Preserve the widget state for painting, but export its corresponding Opt string. */
export function* radioExportValueSteps(field: PdfCosDict, state: string, options: PdfCosNode | undefined): Generator<PdfCosNode | undefined, string | undefined, PdfCosNode | undefined> {
  if (options?.kind !== "array" || state === "Off") return;
  const selected = yield* radioSelectionSteps(field, state, false);
  if (!selected) return;
  const value = yield options.items[selected.index];
  if (value?.kind === "string") return decodePdfString(value);
}
