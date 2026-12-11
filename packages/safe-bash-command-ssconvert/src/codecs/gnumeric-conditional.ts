import type { XmlElement } from "@poe-code/safe-fs/xml";
import { SsconvertError, type CapabilityContext } from "../contracts.js";
import { parseA1, type ImportedValue, type Sheet, type Workbook } from "../workbook.js";
import { metadataNode, type MetadataNode } from "./xlsx-write-support.js";
import { gnode } from "./xlsx-metadata.js";
import { decodeXlsxString } from "@poe-code/spreadsheet-engine/codecs/xlsx-strings";
import { parseExpression } from "../formulas/parser.js";
import { excelGrammar, gnumericGrammar } from "../formulas/conventions.js";
import { serializeExpression } from "../formulas/serialization.js";
import { rewriteReferences } from "../formulas/rewriting.js";
import { applyGnumericStyle } from "./gnumeric-style-regions.js";

const annotation = "urn:poe-code:ssconvert:conditional:1";

/** Keep conditions sparse, including cells that have not been created yet. */
export function xlsxConditionalRegions(book: Workbook, sheet: Sheet, context: CapabilityContext, charge: () => void): ImportedValue[] {
  const regions: ImportedValue[] = [];
  const unsupported = (detail: string): never => {
    throw new SsconvertError("unsupported-feature", `Unsupported XLSX conditional formatting in '${sheet.name}': ${detail}`);
  };
  const check = (node: MetadataNode, attributes: string[], children: string[]) => {
    charge();
    if (node.namespace !== "http://schemas.openxmlformats.org/spreadsheetml/2006/main") unsupported(`namespace '${node.namespace}'`);
    for (const key of Object.keys(node.attributes)) if (!attributes.includes(key)) unsupported(`${node.name} attribute '${key}'`);
    for (const child of node.children) if (!children.includes(child.name)) unsupported(`${node.name} element '${child.name}'`);
  };
  const flag = (value: string | undefined, fallback: boolean): string => {
    if (value === undefined) return fallback ? "1" : "0";
    if (!["0", "1", "false", "true"].includes(value)) return unsupported(`boolean '${value}'`);
    return value === "1" || value === "true" ? "1" : "0";
  };
  const color = (node: MetadataNode): string => {
    check(node, ["rgb"], []);
    const rgb = node.attributes.rgb?.toUpperCase();
    if (!rgb || rgb.length !== 8 || ![...rgb].every(c => "0123456789ABCDEF".includes(c))) return unsupported("differential color");
    return [2, 4, 6].map(at => rgb.slice(at, at + 2).repeat(2)).join(":");
  };
  let dxfs: MetadataNode | undefined;
  const differential = (id: string | undefined): ImportedValue => {
    if (id === undefined) return gnode("Style");
    dxfs ??= metadataNode(book.unsupportedRecords?.find(r => r.kind === "dxfs")?.data, charge);
    const dxf = dxfs?.children[Number(id)];
    if (!id.trim() || !Number.isInteger(Number(id)) || Number(id) < 0 || !dxf || dxf.name !== "dxf") return unsupported(`differential style '${id}'`);
    check(dxf, [], ["font", "fill"]);
    const style: Record<string, string | number> = {}, children: ImportedValue[] = [];
    for (const part of dxf.children) {
      if (part.name === "fill") {
        check(part, [], ["patternFill"]);
        const pattern = part.children[0];
        if (part.children.length !== 1 || !pattern) return unsupported("differential fill");
        check(pattern, ["patternType"], ["fgColor", "bgColor"]);
        if (pattern.attributes.patternType !== "solid") return unsupported(`fill pattern '${pattern.attributes.patternType}'`);
        style.Shade = 1;
        for (const c of pattern.children) style[c.name === "fgColor" ? "PatternColor" : "Back"] = color(c);
      } else {
        check(part, [], ["b", "i", "sz", "u", "name", "color"]);
        const font: Record<string, string> = {};
        let name = "";
        for (const property of part.children) {
          if (property.name === "color") { style.Fore = color(property); continue; }
          check(property, ["val"], []);
          const value = property.attributes.val;
          if (property.name === "b" || property.name === "i") font[property.name === "b" ? "Bold" : "Italic"] = flag(value, true);
          else if (property.name === "name") name = decodeXlsxString(value ?? "");
          else if (property.name === "sz") {
            if (!value || !Number.isFinite(Number(value)) || Number(value) <= 0) unsupported("font size");
            font.Unit = value!;
          } else {
            const underline = ["none", "single", "double", "singleAccounting", "doubleAccounting"].indexOf(value ?? "single");
            if (underline < 0) unsupported(`underline '${value}'`);
            font.Underline = String(underline);
          }
        }
        children.push(gnode("Font", font, [], name));
      }
    }
    return gnode("Style", style, children);
  };
  for (const record of sheet.unsupportedRecords ?? []) {
    charge();
    if (record.kind !== "conditionalFormatting" && record.kind !== "extLst") continue;
    const node = metadataNode(record.data, charge);
    if (!node) return unsupported("invalid metadata");
    if (record.kind === "extLst") {
      if (node.children.some(ext => ext.children.some(n => n.name === "conditionalFormattings" || n.name === "conditionalFormatting"))) unsupported("extended rules");
      continue;
    }
    check(node, ["sqref"], ["cfRule"]);
    const ranges = (node.attributes.sqref ?? "").split(" ").filter(Boolean).map(ref => {
      charge();
      const parts = ref.split(":");
      try {
        const first = parseA1(parts[0]!), last = parseA1(parts[1] ?? parts[0]!);
        if (parts.length > 2 || first.row > last.row || first.column > last.column || last.row >= 1048576 || last.column >= 16384) return unsupported(`range '${ref}'`);
        return { startRow: first.row, startCol: first.column, endRow: last.row, endCol: last.column };
      } catch { return unsupported(`range '${ref}'`); }
    });
    if (!ranges.length) unsupported("missing range");
    const origin = ranges[0]!, conditions: ImportedValue[] = [];
    for (const rule of [...node.children].sort((a, b) => { charge(); return Number(a.attributes.priority) - Number(b.attributes.priority); })) {
      check(rule, ["type", "operator", "priority", "stopIfTrue", "dxfId"], ["formula"]);
      const a = rule.attributes;
      if (a.type !== "cellIs" && a.type !== "expression") unsupported(`type '${a.type}'`);
      const operators = ["between", "notBetween", "equal", "notEqual", "greaterThan", "lessThan", "greaterThanOrEqual", "lessThanOrEqual"];
      const op = a.type === "expression" ? 8 : operators.indexOf(a.operator ?? "");
      if (op < 0 || a.type === "expression" && a.operator !== undefined) unsupported(`operator '${a.operator}'`);
      const priority = Number(a.priority);
      if (!Number.isSafeInteger(priority) || priority <= 0) unsupported(`priority '${a.priority}'`);
      if (rule.children.length !== (op < 2 ? 2 : 1)) unsupported("formula count");
      const expressions = rule.children.map((expr, index) => {
        check(expr, [], []);
        const text = decodeXlsxString(expr.text);
        const parsed = parseExpression(text.startsWith("=") ? text : "=" + text, { grammar: excelGrammar,
          position: { sheet: sheet.id, row: origin.startRow, column: origin.startCol }, signal: context.signal,
          maximumDepth: context.limits.formulaDepth, maximumLength: context.limits.inputBytes, maximumNodes: context.limits.workbookNodes ?? Infinity });
        if (!parsed.ok) return unsupported("formula");
        return gnode(`Expression${index}`, {}, [], serializeExpression(parsed.document, gnumericGrammar, false, true).slice(1));
      });
      conditions.push({ name: "Condition", namespace: "http://www.gnumeric.org/v10.dtd", text: "", children: [...expressions, differential(a.dxfId)],
        attributes: [{ name: "Operator", namespace: "", value: String(op) },
          ...Object.entries({ Priority: String(priority), StopIfTrue: flag(a.stopIfTrue, false),
            AnchorRow: String(origin.startRow), AnchorColumn: String(origin.startCol) }).map(([name, value]) => ({ name, namespace: annotation, value }))] });
    }
    for (const range of ranges) regions.push(gnode("StyleRegion", range, [gnode("Style", {}, conditions)]));
  }
  return regions;
}

/** Conditional rules accumulate on intersections; ordinary formatting remains a sparse patch. */
export function mergeConditionalStyles(previous: XmlElement, patch: XmlElement, charge: () => void): XmlElement {
  const isCondition = (n: XmlElement) => n.localName === "Condition" && n.namespace === patch.namespace;
  const conditions = [...previous.children.filter(isCondition), ...patch.children.filter(isCondition)];
  const style = applyGnumericStyle({ ...previous, children: previous.children.filter(n => !isCondition(n)) },
    { ...patch, children: patch.children.filter(n => !isCondition(n)) }, charge);
  conditions.sort((a, b) => { charge(); return Number(a.attributes.find(a => a.localName === "Priority")?.value ?? 0) - Number(b.attributes.find(a => a.localName === "Priority")?.value ?? 0); });
  const children = [...style.children, ...conditions];
  return { ...style, children, content: children };
}

/** Splitting style regions must move relative formulas with their new top-left cell. */
export function rebaseConditionalRegion(region: XmlElement, sheet: Sheet, context: CapabilityContext, charge: () => void): XmlElement {
  const position = { sheet: sheet.id, row: Number(region.attributes.find(a => a.localName === "startRow")?.value),
    column: Number(region.attributes.find(a => a.localName === "startCol")?.value) };
  const children = region.children.map(style => {
    const children = style.children.map(condition => {
      charge();
      const anchor = (name: string) => condition.attributes.find(a => a.namespace === annotation && a.localName === name)?.value;
      if (condition.localName !== "Condition" || anchor("AnchorRow") === undefined) return condition;
      const children = condition.children.map(expr => {
        if (expr.localName !== "Expression0" && expr.localName !== "Expression1") return expr;
        const parsed = parseExpression("=" + expr.text, { grammar: gnumericGrammar,
          position: { sheet: sheet.id, row: Number(anchor("AnchorRow")), column: Number(anchor("AnchorColumn")) }, signal: context.signal,
          maximumDepth: context.limits.formulaDepth, maximumLength: context.limits.inputBytes, maximumNodes: context.limits.workbookNodes ?? Infinity });
        if (!parsed.ok) throw new SsconvertError("unsupported-feature", "Unsupported conditional formula relocation");
        const text = rewriteReferences(parsed.document, { position, translation: "copy", signal: context.signal }).slice(1);
        return { ...expr, text, content: [{ kind: "text" as const, text }] };
      });
      return { ...condition, children, content: children, attributes: condition.attributes.filter(a => a.namespace !== annotation || !["AnchorRow", "AnchorColumn"].includes(a.localName)) };
    });
    return { ...style, children, content: children };
  });
  return { ...region, children, content: children };
}
