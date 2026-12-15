import { SsconvertError, type CapabilityContext } from "@poe-code/spreadsheet-engine/contracts";
import { parseA1, type ImportedValue, type Sheet, type Workbook } from "@poe-code/spreadsheet-ast";
import { metadataNode, type MetadataNode } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { gnode } from "./xlsx-metadata.js";
import { decodeXlsxString } from "@poe-code/spreadsheet-engine/codecs/xlsx-strings";
import { parseExpression } from "@poe-code/spreadsheet-engine/formulas/parser";
import { excelGrammar, gnumericGrammar } from "@poe-code/spreadsheet-engine/formulas/conventions";
import { serializeExpression } from "@poe-code/spreadsheet-engine/formulas/serialization";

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

