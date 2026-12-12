import { cosDict, cosName, dictGet, dictSet, type PdfCosDict, type PdfCosNode, type PdfCosString } from "../ast.js";
import { parseContentOperators } from "../content/operator-parser.js";
import { serializeCosNodeBytes } from "../cos/writer.js";

type ResourceNames = Map<string, Map<string, string>>;

/** Both inputs belong to the destination graph. New dictionaries keep page and
 * appearance resources sharing the original dictionaries untouched. */
export function* mergeFormResourcesSteps(target: PdfCosNode | undefined, source: PdfCosNode | undefined): Generator<PdfCosNode | undefined, { resources: PdfCosDict; names: ResourceNames }, PdfCosNode | undefined> {
  const previous = yield target, incoming = yield source;
  const resources = cosDict({}), names: ResourceNames = new Map();
  if (previous?.kind === "dict") for (const entry of previous.entries) dictSet(resources, entry.key.decoded, entry.value);
  if (incoming?.kind === "dict") for (const entry of incoming.entries) {
    const category = entry.key.decoded, additions = yield entry.value, existing = yield dictGet(resources, category);
    if (additions?.kind !== "dict") { if (!existing) dictSet(resources, category, entry.value); continue; }
    const merged = cosDict({}), renamed = new Map<string, string>();
    if (existing?.kind === "dict") for (const item of existing.entries) dictSet(merged, item.key.decoded, item.value);
    // Reserve incoming names too: renaming F1 must not steal a source's F1_1.
    const reserved = new Set([...merged.entries, ...additions.entries].map(item => item.key.decoded));
    for (const item of additions.entries) {
      const name = item.key.decoded, old = dictGet(merged, name);
      let replacement = name;
      if (old && !(old.kind === "ref" && item.value.kind === "ref" && old.objectNumber === item.value.objectNumber && old.generationNumber === item.value.generationNumber)) {
        let suffix = 1;
        while (reserved.has(`${name}_${suffix}`)) suffix++;
        replacement = `${name}_${suffix}`; reserved.add(replacement); renamed.set(name, replacement);
      }
      dictSet(merged, replacement, item.value);
    }
    names.set(category, renamed); dictSet(resources, category, merged);
  }
  return { resources, names };
}

/** Rewrite resource operands only, preserving every other byte of the DA. */
export function renameFormAppearance(appearance: PdfCosString, names: ResourceNames): PdfCosString {
  const replacements: { start: number; end: number; bytes: Uint8Array }[] = [];
  for (const { operator, operands } of parseContentOperators(appearance.bytes)) {
    const category = operator === "Tf" ? "Font" : operator === "gs" ? "ExtGState" : operator === "cs" || operator === "CS" ? "ColorSpace" : operator === "scn" || operator === "SCN" ? "Pattern" : undefined;
    const operand = category === "Pattern" ? operands.at(-1) : operands[0];
    const replacement = category && operand?.kind === "name" ? names.get(category)?.get(operand.decoded) : undefined;
    if (replacement && operand?.span) replacements.push({ ...operand.span, bytes: serializeCosNodeBytes(cosName(replacement)) });
  }
  if (!replacements.length) return appearance;
  const bytes = new Uint8Array(appearance.bytes.length + replacements.reduce((sum, item) => sum + item.bytes.length - (item.end - item.start), 0));
  let from = 0, to = 0;
  for (const item of replacements) {
    bytes.set(appearance.bytes.subarray(from, item.start), to); to += item.start - from;
    bytes.set(item.bytes, to); to += item.bytes.length; from = item.end;
  }
  bytes.set(appearance.bytes.subarray(from), to);
  return { kind: "string", encoding: appearance.encoding, bytes };
}
