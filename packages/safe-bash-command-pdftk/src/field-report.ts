import { radioExportSteps } from "./radio-export.js";
import { decodePdfString, dictGet, PdfError, PdfMemoryArena, type PdfCosDict, type PdfCosNode, type PdfMemoryBudget } from "@poe-code/pdf-ast";
import { encodePdftkCharacter } from "./info-text.js";

type ReportSteps<T = void> = Generator<PdfCosNode | string | undefined, T, PdfCosNode | undefined>;

/** Strings are report chunks; COS nodes request resolution by the buffered or
 * retained reader. The report owns its traversal, leaving terminal-field APIs alone. */
export function* fieldReportSteps(root: PdfCosNode, utf8: boolean, maxDepth: number, memoryBudget?: PdfMemoryBudget): ReportSteps {
  const active = new Set<number>();
  const text = (value: PdfCosNode | undefined) => value?.kind === "string" ? decodePdfString(value) : value?.kind === "name" ? value.decoded : undefined;
  function* line(prefix: string, value: string | number): ReportSteps {
    let part = prefix;
    for (const char of String(value)) {
      part += utf8 ? char : encodePdftkCharacter(char);
      if (part.length >= 4096) { yield part; part = ""; }
    }
    yield part + "\n";
  }
  function* inherited(dict: PdfCosDict, key: string): ReportSteps<PdfCosNode | undefined> {
    const seen = new Set<number>();
    let current: PdfCosNode | undefined = dict;
    for (let depth = 0; current?.kind === "dict"; depth++) {
      if (depth > maxDepth) throw new PdfError("E_LIMIT", "PDF form field depth limit exceeded");
      const value = dictGet(current, key);
      if (value !== undefined) return yield value;
      const parent = dictGet(current, "Parent");
      if (parent?.kind === "ref") { if (seen.has(parent.objectNumber)) return; seen.add(parent.objectNumber); }
      current = yield parent;
    }
  }
  function* field(node: PdfCosNode, prefix = "", parentFt = "", parentFlags = 0, parentQ = 0, parentMax?: number, depth = 0): ReportSteps<boolean> {
    if (depth > maxDepth) throw new PdfError("E_LIMIT", "PDF form field depth limit exceeded");
    if (node.kind === "ref" && active.has(node.objectNumber)) return false;
    const resolved = yield node;
    if (resolved?.kind !== "dict") return false;
    const dict = resolved;
    const arena = new PdfMemoryArena(memoryBudget);
    if (node.kind === "ref") active.add(node.objectNumber);
    try {
      const partial = text(yield dictGet(dict, "T")) ?? "";
      arena.retain((prefix.length + partial.length + 1) * 2 + 128);
      const name = prefix && partial ? `${prefix}.${partial}` : partial || prefix;
      const ownFt = yield dictGet(dict, "FT"), ownFlags = yield dictGet(dict, "Ff"), ownQ = yield dictGet(dict, "Q"), ownMax = yield dictGet(dict, "MaxLen");
      const ft = ownFt?.kind === "name" ? ownFt.decoded : parentFt;
      const flags = ownFlags?.kind === "number" ? ownFlags.value : parentFlags;
      const q = ownQ?.kind === "number" ? ownQ.value : parentQ;
      const max = ownMax?.kind === "number" ? ownMax.value : parentMax;
      const kids = yield dictGet(dict, "Kids");
      let branch = false, namedLeaf = false;
      if (kids?.kind === "array" && kids.items.length) {
        for (const kid of kids.items) {
          const child = yield kid;
          if (child?.kind === "dict" && dictGet(child, "T")) { branch = true; break; }
        }
        if (branch || !ft || !name) {
          branch = true;
          for (const kid of kids.items) {
            const child = yield kid;
            // Widget-only children contribute appearance states, never records.
            if (child?.kind === "dict" && dictGet(child, "T")) {
              if (yield* field(kid, name, ft, flags, q, max, depth + 1)) namedLeaf = true;
            }
          }
        }
      }
      // PDFtk propagates names only from nodes without Kids, even when an
      // empty Kids array or widget children caused the child itself to print.
      if (namedLeaf || !name) return namedLeaf;
      const choices = yield* inherited(dict, "Opt");
      const radioOptions = ft === "Btn" && (flags & 32768) !== 0 && choices?.kind === "array";
      const seen = new Set<string>();
      function* options(): ReportSteps {
        function* option(value: string | undefined): ReportSteps {
          if (!value || seen.has(value)) return;
          arena.retain(value.length * 2 + 64); seen.add(value);
          yield* line("FieldStateOption: ", value);
        }
        function* appearances(owner: PdfCosDict): ReportSteps {
          const ap = yield dictGet(owner, "AP");
          const normal = ap?.kind === "dict" ? yield dictGet(ap, "N") : undefined;
          if (normal?.kind === "dict") for (const entry of normal.entries) yield* option(entry.key.decoded);
        }
        if (ft === "Btn") yield* option("Off");
        if (ft === "Btn" && !radioOptions) {
          yield* appearances(dict);
          if (kids?.kind === "array") for (const kid of kids.items) { const child = yield kid; if (child?.kind === "dict") yield* appearances(child); }
          if (seen.size === 1) yield* option("Yes");
        }
        if (choices?.kind === "array") for (const item of choices.items) {
          let value = yield item;
          if (ft === "Ch" && value?.kind === "array" && value.items.length === 2) {
            const exported = text(yield value.items[0]), display = text(yield value.items[1]);
            if (exported !== undefined && display !== undefined) {
              yield* line("FieldStateOption: ", exported);
              yield* line("FieldStateOptionDisplay: ", display);
            }
            continue;
          }
          if (value?.kind === "array" && value.items.length) value = yield value.items[value.items.length - 1];
          yield* option(text(value));
        }
      }
      function* onState(): ReportSteps<string> {
        function* appearance(owner: PdfCosDict): ReportSteps<string | undefined> {
          const ap = yield dictGet(owner, "AP"), normal = ap?.kind === "dict" ? yield dictGet(ap, "N") : undefined;
          if (normal?.kind === "dict") for (const entry of normal.entries) if (entry.key.decoded && entry.key.decoded !== "Off") return entry.key.decoded;
        }
        const own = yield* appearance(dict); if (own) return own;
        if (kids?.kind === "array") for (const kid of kids.items) { const child = yield kid; if (child?.kind === "dict") { const found = yield* appearance(child); if (found) return found; } }
        return "Yes";
      }
      yield "---\n";
      yield* line("FieldType: ", ft === "Btn" ? "Button" : ft === "Ch" ? "Choice" : branch && !ft ? "" : "Text");
      yield* line("FieldName: ", name);
      const alt = text(yield* inherited(dict, "TU")); if (alt) yield* line("FieldNameAlt: ", alt);
      yield* line("FieldFlags: ", flags);
      const value = yield* inherited(dict, "V");
      if (ft === "Btn") {
        const state = value?.kind === "name" ? value.decoded : value?.kind === "boolean" && value.value ? yield* onState() : "Off";
        const exported = radioOptions ? yield* radioExportSteps(dict, maxDepth) : undefined;
        yield* line("FieldValue: ", exported ?? state);
      }
      else if (value?.kind === "array") {
        let any = false;
        for (const item of value.items) { const selected = text(yield item); if (selected !== undefined) { any = true; yield* line("FieldValue: ", selected); } }
        if (!any && !branch) yield* line("FieldValue: ", "");
      } else if (value !== undefined) yield* line("FieldValue: ", text(value) ?? "");
      const defaultValue = text(yield* inherited(dict, "DV")); if (defaultValue) yield* line("FieldValueDefault: ", defaultValue);
      yield* line("FieldJustification: ", q === 1 ? "Centered" : q === 2 ? "Right" : "Left");
      yield* options();
      if (max !== undefined) yield* line("FieldMaxLength: ", max);
      return dictGet(dict, "T") !== undefined && dictGet(dict, "Kids") === undefined;
    } finally { arena.close(); if (node.kind === "ref") active.delete(node.objectNumber); }
  }
  const catalog = yield root, form = catalog?.kind === "dict" ? yield dictGet(catalog, "AcroForm") : undefined;
  const fields = form?.kind === "dict" ? yield dictGet(form, "Fields") : undefined;
  if (fields?.kind === "array") for (const item of fields.items) yield* field(item);
}
