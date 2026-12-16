import { decodePdfString, type PdfCosDict, type PdfCosNode } from "../ast.js";
import type { FormAppearanceFont } from "./form-appearance-font.js";
import { defaultAppearanceSteps, inherited } from "./default-appearance.js";

type Resolve<T> = Generator<PdfCosNode | undefined, T, PdfCosNode | undefined>;

/** List boxes paint option rows, not the text-field representation of /V.
 * Share resolution and layout between the buffered and retained writers. */
export function* listAppearanceSteps(widget: PdfCosDict, field: PdfCosDict, form: PdfCosDict, width: number, height: number, frame: string, font: FormAppearanceFont, replacementFont?: string): Resolve<{ font: PdfCosNode; chunks: Iterable<Uint8Array> }> {
  const da = yield* defaultAppearanceSteps(widget, field, form, height, replacementFont);
  const options = yield* inherited(field, "Opt"), indices = yield* inherited(field, "I"), value = yield* inherited(field, "V");
  const values = new Set<string>();
  for (const item of value?.kind === "array" ? value.items : value ? [value] : []) {
    const selected = yield item;
    if (selected?.kind === "string") values.add(decodePdfString(selected));
  }
  const selected = new Set<number>();
  if (indices?.kind === "array") for (const item of indices.items) {
    const index = yield item;
    if (index?.kind === "number" && Number.isInteger(index.value) && index.value >= 0 && options?.kind === "array" && index.value < options.items.length) selected.add(index.value);
  }
  function* option(index: number): Resolve<{ value: string; label: string }> {
    const item = yield options?.kind === "array" ? options.items[index] : undefined;
    const exported = item?.kind === "array" ? yield item.items[0] : item;
    const display = item?.kind === "array" ? yield item.items[1] : item;
    return { value: exported?.kind === "string" ? decodePdfString(exported) : "", label: display?.kind === "string" ? decodePdfString(display) : "" };
  }
  const count = options?.kind === "array" ? options.items.length : 0;
  if (indices?.kind !== "array" && values.size) for (let index = 0; index < count; index++) {
    const row = yield* option(index);
    if (values.has(row.value)) selected.add(index);
  }
  const leading = da.fontSize * 1.2, rows = Math.max(1, Math.floor((height - 4) / leading));
  let firstSelected: number | undefined;
  for (const index of selected) if (firstSelected === undefined || index < firstSelected) firstSelected = index;
  const ti = yield* inherited(field, "TI");
  let top = ti?.kind === "number" && Number.isFinite(ti.value) ? Math.min(Math.max(0, Math.floor(ti.value)), Math.max(0, count - 1)) : Math.max(0, (firstSelected ?? 1) - 1);
  if (firstSelected !== undefined && (firstSelected < top || firstSelected >= top + rows)) top = Math.max(0, firstSelected - Math.min(1, rows - 1));
  const visible: { label: string; selected: boolean }[] = [];
  for (let index = top; index < Math.min(count, top + rows); index++) visible.push({ label: (yield* option(index)).label, selected: selected.has(index) });
  function* chunks(): Generator<Uint8Array> {
    const encoder = new TextEncoder();
    yield encoder.encode(`${frame}/Tx BMC q 2 2 ${Math.max(0, width - 4)} ${Math.max(0, height - 4)} re W n\n`);
    for (let row = 0; row < visible.length; row++) {
      const entry = visible[row]!, y = height - 2 - (row + 1) * leading;
      if (entry.selected) yield encoder.encode(`q 0.75 g 2 ${y} ${Math.max(0, width - 4)} ${leading} re f Q\n`);
      yield encoder.encode(`BT ${da.colorOp ?? "0 g"} /F1 ${da.fontSize} Tf 1 0 0 1 2 ${y + da.fontSize * 0.2} Tm <`);
      let hex = "";
      for (const character of entry.label) {
        const encoded = font.encodeCharacter(character);
        for (let i = 0; i < (typeof encoded === "number" ? 1 : encoded.length); i++) {
          hex += (typeof encoded === "number" ? encoded : encoded[i]!).toString(16).padStart(2, "0");
          if (hex.length === 4096) { yield encoder.encode(hex); hex = ""; }
        }
      }
      yield encoder.encode(`${hex}> Tj ET\n`);
    }
    yield encoder.encode("Q EMC\n");
  }
  return { font: da.font, chunks: chunks() };
}
