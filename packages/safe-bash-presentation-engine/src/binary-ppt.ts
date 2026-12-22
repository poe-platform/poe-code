import { sha256 } from "safe-bash-checksum-engine/sha256";
import { OfficeError } from "./errors.js";
import { openBinaryPresentation } from "./binary-ppt-compound.js";
import type { SelectionContext } from "./selectors.js";
import type { ReplacePresentationTextOptions, TextReplacementResult } from "./text-replacement.js";

interface RecordEntry { offset: number; end: number; type: number; instance: number; parent?: RecordEntry }

/** MS-PPT records and MS-ODRAW containers share the same eight-byte record header. */
export function replaceBinaryPresentationText(bytes: Uint8Array, options: ReplacePresentationTextOptions, context: SelectionContext): TextReplacementResult {
  const fail = (message: string): never => { throw new OfficeError("unsupported-edit", message, "validate-intent"); };
  const selection = options.select, position = selection?.position;
  if (!options.first || options.all || options.occurrence !== undefined || options.style || options.shape || options.allowEmpty
    || (options.scope !== undefined && options.scope !== "slides") || selection?.kind !== "slide" || !position
    || Object.keys(selection).some(key => !["kind", "position"].includes(key)))
    fail("Binary PPT replacement requires an explicit slide, --first, and an exact whole text-box match; formatting overrides are unsupported.");
  const slideNumber = position!.value + (position!.coordinateSystem === "zero-based" ? 1 : 0);
  if (!Number.isSafeInteger(slideNumber) || slideNumber < 1) fail("Invalid binary PPT slide position.");
  if ([...options.with].some(character => ["\r", "\n", "\v", "\t"].includes(character))) fail("Binary PPT replacement requires a single paragraph.");
  const compound = openBinaryPresentation(bytes, context);
  const document = compound.read("PowerPoint Document"), currentUser = compound.read("Current User");
  const data = new DataView(document.buffer), user = new DataView(currentUser.buffer);
  if (currentUser.length < 28 || user.getUint16(2, true) !== 4086 || user.getUint32(4, true) + 8 !== currentUser.length
    || user.getUint32(12, true) !== 0xe391c05f) fail("Encrypted or invalid binary PPT Current User stream.");
  const records = new Map<number, RecordEntry>();
  function walk(start: number, end: number, depth: number, parent?: RecordEntry) {
    if (depth > context.xmlLimits.maxDepth) fail("Binary PPT record depth exceeded.");
    while (start < end) {
      context.signal?.throwIfAborted();
      if (start + 8 > end || records.size >= context.xmlLimits.maxNodes) fail("Invalid or excessive binary PPT records.");
      const next = start + 8 + data.getUint32(start + 4, true), version = data.getUint16(start, true);
      if (next > end) fail("Truncated binary PPT record.");
      const record: RecordEntry = { offset: start, end: next, type: data.getUint16(start + 2, true), instance: version >>> 4, ...(parent ? { parent } : {}) };
      records.set(start, record);
      if ((version & 15) === 15) walk(start + 8, next, depth + 1, record);
      start = next;
    }
  }
  walk(0, document.length, 0);
  function target(at: number, types?: number[]): RecordEntry {
    const record = records.get(at);
    if (!record || record.parent || (types && !types.includes(record.type))) return fail("Binary PPT pointer does not target the expected object record boundary.");
    return record;
  }
  const references: number[] = [], directories = new Map<number, Map<number, number>>();
  for (const record of records.values()) {
    if ([6001, 6002].includes(record.type)) {
      if (record.parent) fail("Nested binary PPT persistence directory.");
      const objects = new Map<number, number>();
      for (let at = record.offset + 8; at < record.end;) {
        if (at + 4 > record.end) fail("Truncated binary PPT persistence entry.");
        const header = data.getUint32(at, true), first = header & 0xfffff, count = header >>> 20;
        at += 4;
        if (!first || !count || first + count > 0x100000 || at + count * 4 > record.end) fail("Invalid binary PPT persistence range.");
        for (let i = 0; i < count; i++, at += 4) {
          const offset = data.getUint32(at, true); target(offset);
          if (objects.has(first + i)) fail("Duplicate binary PPT persistence identity.");
          objects.set(first + i, offset); references.push(at);
        }
      }
      directories.set(record.offset, objects);
    } else if (record.type === 4085) {
      if (record.parent || record.end - record.offset !== 36) fail("Encrypted or unsupported binary PPT edit record.");
      const previous = data.getUint32(record.offset + 16, true);
      if (previous) { target(previous, [4085]); references.push(record.offset + 16); }
      target(data.getUint32(record.offset + 20, true), [6001, 6002]); references.push(record.offset + 20);
    }
  }
  const objects = new Map<number, number>(), visited = new Set<number>();
  const currentEdit = user.getUint32(16, true);
  let edit = currentEdit;
  while (edit) {
    target(edit, [4085]);
    if (visited.has(edit)) fail("Cyclic binary PPT edit chain.");
    visited.add(edit);
    for (const [id, offset] of directories.get(data.getUint32(edit + 20, true))!) if (!objects.has(id)) objects.set(id, offset);
    edit = data.getUint32(edit + 16, true);
  }
  if (!visited.size) fail("Missing active binary PPT edit.");
  const documentId = data.getUint32(currentEdit + 24, true), documentOffset = objects.get(documentId);
  if (documentOffset === undefined) fail("Missing active binary PPT document identity.");
  const activeDocument = target(documentOffset!, [1000]);
  const lists = [...records.values()].filter(record => record.parent === activeDocument && record.type === 4080 && record.instance === 0);
  if (lists.length !== 1) fail("Unsupported binary PPT slide list.");
  const slides = [...records.values()].filter(record => record.parent === lists[0] && record.type === 1011);
  const slide = slides[slideNumber - 1];
  if (!slide || slide.end - slide.offset !== 28) fail("Binary PPT slide does not exist.");
  const persistId = data.getUint32(slide!.offset + 8, true), slideOffset = objects.get(persistId);
  if (slideOffset === undefined) fail("Missing binary PPT slide persistence identity.");
  const selected = target(slideOffset!, [1006]);
  let text: RecordEntry | undefined;
  for (const record of records.values()) {
    if (record.offset <= selected.offset || record.end > selected.end || record.type !== 4000) continue;
    if ((record.end - record.offset - 8) % 2) fail("Invalid binary PPT UTF-16 text.");
    if (new TextDecoder("utf-16le", { fatal: true, ignoreBOM: true }).decode(document.subarray(record.offset + 8, record.end)) === options.find) { text = record; break; }
  }
  if (!text) throw new OfficeError("missing-selection", "No exact binary PPT text-box match on the selected slide.", "select");
  const siblings = [...records.values()].filter(record => record.parent === text!.parent);
  if (text.parent?.type !== 0xf00d || siblings.some(record => ![3999, 4000, 4001, 4006, 4010].includes(record.type))
    || [3999, 4000, 4001, 4010].some(type => siblings.filter(record => record.type === type).length !== 1))
    fail("Binary PPT text box contains unsupported text records.");
  const style = siblings.find(record => record.type === 4001)!, spec = siblings.find(record => record.type === 4010)!;
  const count = options.find.length + 1, replacementCount = options.with.length + 1;
  // Single PFRun/CFRun only. Read property masks, never infer the CFRun from a physical offset.
  let at = style.offset + 8;
  if (at + 10 > style.end || data.getUint32(at, true) !== count) fail("Binary PPT title requires one complete paragraph run.");
  const paragraphCount = at, paragraphMask = data.getUint32(at + 6, true); at += 10;
  const paragraphFields = [0x0f, 0x80, 0x10, 0x40, 0x800, 0x1000, 0x2000, 0x4000, 0x100, 0x400, 0x8000, 0x10000, 0xe0000, 0x200000];
  const paragraphKnown = paragraphFields.reduce((mask, field) => mask | field, 0) | 0x20;
  if ((paragraphMask & ~paragraphKnown) !== 0) fail("Unsupported binary PPT paragraph properties.");
  for (const field of paragraphFields) if (paragraphMask & field) at += 2;
  if (paragraphMask & 0x20) at += 4;
  if (at + 8 > style.end || data.getUint32(at, true) !== count) fail("Binary PPT title requires one complete character run.");
  const characterCount = at, characterMask = data.getUint32(at + 4, true); at += 8;
  if ((characterMask & ~0xfffff) !== 0) fail("Unsupported binary PPT character properties.");
  if (characterMask & 0xffff) at += 2;
  for (const field of [0x10000, 0x20000, 0x80000]) if (characterMask & field) at += 2;
  if (characterMask & 0x40000) at += 4;
  if (at !== style.end) fail("Mixed binary PPT character runs are unsupported.");
  if (spec.end - spec.offset < 16 || data.getUint32(spec.offset + 8, true) !== count) fail("Binary PPT title requires one complete language run.");
  const specMask = data.getUint32(spec.offset + 12, true);
  if ((specMask & ~7) !== 0 || spec.end - spec.offset !== 16 + [1, 2, 4].filter(bit => specMask & bit).length * 2)
    fail("Unsupported binary PPT language properties.");
  const delta = (options.with.length - options.find.length) * 2, length = document.length + delta;
  if (length > context.limits.maxBytes || length > context.archiveLimits.maxEntryBytes || length > 0xffffffff)
    throw new OfficeError("resource-limit", "Binary PPT text edit exceeds byte limits.", "publish");
  const result = new Uint8Array(length), output = new DataView(result.buffer);
  result.set(document.subarray(0, text.offset + 8));
  for (let i = 0; i < options.with.length; i++) output.setUint16(text.offset + 8 + i * 2, options.with.charCodeAt(i), true);
  result.set(document.subarray(text.end), text.end + delta);
  const relocate = (offset: number) => offset >= text!.end ? offset + delta : offset;
  for (let record: RecordEntry | undefined = text; record; record = record.parent)
    output.setUint32(record.offset + 4, record.end - record.offset - 8 + delta, true);
  for (const reference of references) output.setUint32(relocate(reference), relocate(data.getUint32(reference, true)), true);
  user.setUint32(16, relocate(currentEdit), true);
  for (const offset of [paragraphCount, characterCount, spec.offset + 8]) output.setUint32(relocate(offset), replacementCount, true);
  const fingerprint = Array.from(sha256(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
  return { bytes: compound.save(result, currentUser), affected: 1, locations: [{ fingerprint, scope: "slides", owner: "PowerPoint Document", objectId: String(persistId), coordinateSystem: "identity" }] };
}
