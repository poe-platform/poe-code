import { decodePdfString, dictGet, PdfError, type PdfCosDict, type PdfCosNode } from "@poe-code/pdf-ast";

/** Resolve radio exports from the selected widget, retaining names for other buttons. */
export function* radioExportSteps(field: PdfCosDict, maxDepth: number): Generator<PdfCosNode | undefined, string | undefined, PdfCosNode | undefined> {
  function* inherited(key: string): Generator<PdfCosNode | undefined, PdfCosNode | undefined, PdfCosNode | undefined> {
    let current: PdfCosNode | undefined = field;
    const seen = new Set<number>();
    for (let depth = 0; current?.kind === "dict"; depth++) {
      if (depth > maxDepth) throw new PdfError("E_LIMIT", "PDF form field depth limit exceeded");
      const value = dictGet(current, key);
      if (value !== undefined) return yield value;
      const parent = dictGet(current, "Parent");
      if (parent?.kind === "ref") { if (seen.has(parent.objectNumber)) return; seen.add(parent.objectNumber); }
      current = yield parent;
    }
  }
  const type = yield* inherited("FT"), flags = yield* inherited("Ff");
  if (type?.kind !== "name" || type.decoded !== "Btn" || flags?.kind !== "number" || !(flags.value & 32768)) return;
  const value = yield* inherited("V"), choices = yield* inherited("Opt");
  if (value?.kind !== "name" || value.decoded === "Off" || choices?.kind !== "array") return;
  const kids = yield dictGet(field, "Kids");
  if (kids?.kind !== "array") return;
  let selected: number | undefined;
  for (let index = 0; index < kids.items.length; index++) {
    const widget = yield kids.items[index];
    if (widget?.kind !== "dict") continue;
    const ap = yield dictGet(widget, "AP"), normal = ap?.kind === "dict" ? yield dictGet(ap, "N") : undefined;
    if (normal?.kind !== "dict" || dictGet(normal, value.decoded) === undefined) continue;
    selected ??= index;
    const state = yield dictGet(widget, "AS");
    if (state?.kind === "name" && state.decoded === value.decoded) { selected = index; break; }
  }
  if (selected === undefined) return;
  const exported = yield choices.items[selected];
  if (exported?.kind === "string") return decodePdfString(exported);
}
