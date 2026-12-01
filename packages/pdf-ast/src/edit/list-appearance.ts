import { encodeWinAnsiBytes } from "../fonts/standard14.js";
import { decodePdfString, dictGet, type PdfCosDict, type PdfCosNode } from "../ast.js";


/** Resolve inherited field entries without depending on buffered or retained storage. */
export function* inheritedFormEntry(field: PdfCosDict, key: string): Generator<PdfCosNode | undefined, PdfCosNode | undefined, PdfCosNode | undefined> {
  let current: PdfCosNode | undefined = field;
  const seen = new Set<PdfCosNode>();
  for (let depth = 0; current?.kind === "dict" && depth < 100; depth++) {
    const entry = dictGet(current, key);
    if (entry !== undefined) return yield entry;
    const parent = dictGet(current, "Parent");
    if (!parent || seen.has(parent)) return;
    seen.add(parent); current = yield parent;
  }
}

/** Only visible rows are painted. /I distinguishes duplicate export values. */
export function* listAppearanceSteps(field: PdfCosDict, width: number, height: number, fontSize: number, colorOp?: string): Generator<PdfCosNode | undefined, string, PdfCosNode | undefined> {
  const options = yield* inheritedFormEntry(field, "Opt");
  if (options?.kind !== "array") return "";
  const value = yield* inheritedFormEntry(field, "V");
  const indices = yield* inheritedFormEntry(field, "I");
  const top = yield* inheritedFormEntry(field, "TI");
  const selected = new Set<number>(), values = new Set<string>();
  if (value?.kind === "string") values.add(decodePdfString(value));
  else if (value?.kind === "array") for (const item of value.items) {
    const resolved = yield item;
    if (resolved?.kind === "string") values.add(decodePdfString(resolved));
  }
  if (indices?.kind === "array") for (const item of indices.items) {
    const index = yield item;
    if (index?.kind === "number" && Number.isInteger(index.value) && index.value >= 0 && index.value < options.items.length) selected.add(index.value);
  }
  if (!selected.size) for (let i = 0; i < options.items.length; i++) {
    const option = yield options.items[i];
    const exported = option?.kind === "array" ? yield option.items[0] : option;
    if (exported?.kind === "string" && values.has(decodePdfString(exported))) selected.add(i);
  }
  const rowHeight = fontSize * 1.2, count = Math.max(1, Math.floor((height - 4) / rowHeight));
  const firstSelected = selected.values().next().value;
  const selectionStart = Math.max(0, (firstSelected ?? 0) - Math.min(1, count - 1));
  let start = top?.kind === "number" ? Math.max(0, Math.min(options.items.length - 1, Math.floor(top.value))) : selectionStart;
  if (firstSelected !== undefined && (firstSelected < start || firstSelected >= start + count)) start = selectionStart;
  let content = `/Tx BMC q 2 2 ${width - 4} ${height - 4} re W n `;
  for (let i = start; i < Math.min(options.items.length, start + count); i++) {
    const option = yield options.items[i];
    const display = option?.kind === "array" ? yield option.items[1] : option;
    if (display?.kind !== "string") continue;
    const y = height - 2 - (i - start + 1) * rowHeight;
    if (selected.has(i)) content += `q 0.75 g 2 ${y} ${width - 4} ${rowHeight} re f Q `;
    let label = "";
    for (const byte of encodeWinAnsiBytes(decodePdfString(display))) {
      label += byte < 32 || byte >= 127 ? `\\${byte.toString(8).padStart(3, "0")}` : (byte === 40 || byte === 41 || byte === 92 ? "\\" : "") + String.fromCharCode(byte);
    }
    content += `BT ${colorOp ?? "0 g"} /F1 ${fontSize} Tf 1 0 0 1 2 ${y + fontSize * 0.2} Tm (${label}) Tj ET `;
  }
  return content + "Q EMC\n";
}
