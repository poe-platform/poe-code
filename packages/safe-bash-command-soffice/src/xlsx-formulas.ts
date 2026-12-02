import { calcTextGeneralNumber } from "./xlsx-dates.js";
import { refreshXlsxPivotValues } from "./xlsx-pivot-values.js";
import { resolvePath } from "@poe-code/safe-fs/core";
import { decodeXlsxString } from "@poe-code/spreadsheet-engine/codecs/xlsx-strings";
import { defaultSsconvertLimits, parseA1, type Cell, type CellValue, type ImportedValue, type Sheet, type UnsupportedRecord } from "@poe-code/spreadsheet-engine";
import { recalculateWorkbookSteps } from "@poe-code/spreadsheet-engine/formulas/evaluator";
import { parseExpression } from "@poe-code/spreadsheet-engine/formulas/parser";
import { excelGrammar, gnumericGrammar } from "@poe-code/spreadsheet-engine/formulas/conventions";
import { serializeExpression } from "@poe-code/spreadsheet-engine/formulas/serialization";
import { rewriteReferences } from "@poe-code/spreadsheet-engine/formulas/rewriting";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";

/** Fill missing formula caches, direct references and live pivot values for cell exports. */
export function* calculateMissingXlsxFormulas(entries: ReadonlyMap<string, string>, selected: string,
  signal: AbortSignal): Generator<void, Map<string, CellValue>> {
  const attribute = (node: XmlElement, name: string) => node.attributes.find(item => item.localName === name)?.value;
  const child = (node: XmlElement, name: string) => node.children.find(item => item.localName === name);
  const text = (node: XmlElement): string => node.localName === "t" ? node.text : node.children.map(text).join("");
  const needsCalculation = (node: XmlElement): boolean => {
    const formula = child(node, "f"), value = child(node, "v");
    // An empty string cache is a valid result. Empty numeric <v/> is not.
    if (!formula) return false;
    if (!value?.text && (attribute(node, "t") !== "str" || !value)) return true;
    // Direct references are safe to refresh; retain dialect-sensitive function caches.
    if (!formula.text || attribute(node, "t") !== "str") return false;
    const parsed = parseExpression("=" + formula.text, {
      grammar: excelGrammar, maximumDepth: defaultSsconvertLimits.formulaDepth, signal,
      position: { sheet: selected, row: 0, column: 0 }
    });
    if (!parsed.ok) return false;
    let root = parsed.document.root;
    while (root.kind === "parentheses") root = root.child;
    return root.kind === "reference" && !root.first.workbook && !root.last?.workbook;
  };
  const selectedSheet = parseXml(entries.get(selected)!);
  const slash = selected.lastIndexOf("/"), selectedRelations = entries.get(selected.slice(0, slash + 1) + "_rels/" + selected.slice(slash + 1) + ".rels");
  const hasPivots = !!selectedRelations && parseXml(selectedRelations).children.some(node => attribute(node, "Type")?.endsWith("/pivotTable"));
  if (!hasPivots && !child(selectedSheet, "sheetData")?.children.some(row => row.children.some(cell => cell.localName === "c" && needsCalculation(cell)))) return new Map();
  const sheets: Sheet[] = [];
  const sharedXml = entries.get("xl/sharedStrings.xml");
  const strings = sharedXml ? parseXml(sharedXml).children.filter(node => node.localName === "si").map(node => decodeXlsxString(text(node))) : [];
  const workbookXml = entries.get("xl/workbook.xml");
  const workbook = workbookXml ? parseXml(workbookXml) : undefined;
  const sheetNames = workbook ? child(workbook, "sheets")?.children ?? [] : [];
  const relationshipsXml = entries.get("xl/_rels/workbook.xml.rels");
  const relationships = relationshipsXml ? parseXml(relationshipsXml).children : [];
  const metadataByPath = new Map<string, XmlElement>();
  for (const metadata of sheetNames) {
    const relation = relationships.find(node => attribute(node, "Id") === attribute(metadata, "id"));
    const target = relation && attribute(relation, "Target");
    if (target) metadataByPath.set(resolvePath("/xl", target).slice(1), metadata);
  }
  const pivotRecords = (path: string): UnsupportedRecord[] => {
    const slash = path.lastIndexOf("/"), rels = entries.get(path.slice(0, slash + 1) + "_rels/" + path.slice(slash + 1) + ".rels");
    if (!rels) return [];
    const result: UnsupportedRecord[] = [];
    for (const relation of parseXml(rels).children) {
      const type = attribute(relation, "Type")?.split("/").at(-1);
      if (!["pivotTable", "pivotCacheDefinition"].includes(type ?? "") || attribute(relation, "TargetMode") === "External") continue;
      const target = attribute(relation, "Target");
      if (!target) continue;
      const source = resolvePath("/" + path.slice(0, slash), target).slice(1), xml = entries.get(source);
      if (!xml) throw new Error("Missing XLSX pivot definition");
      const cache = workbook && child(workbook, "pivotCaches")?.children.find(node => attribute(node, "id") === attribute(relation, "Id"));
      result.push({ source, kind: type === "pivotTable" ? "pivotTableDefinition" : "pivotCacheDefinition", disposition: "retained",
        data: { xml, ...(cache ? { cacheId: attribute(cache, "cacheId")! } : {}) } });
    }
    return result;
  };
  const tableData = (node: XmlElement): ImportedValue => ({
    name: node.localName, namespace: node.namespace, text: node.text,
    attributes: Object.fromEntries(node.attributes.map(item => [item.name, item.value])),
    children: node.children.map(tableData)
  });
  // Workbook relationships define sheet order; ZIP member order has no spreadsheet meaning.
  for (const path of new Set([...metadataByPath.keys(), ...entries.keys()])) {
    if (!metadataByPath.has(path) && (!path.startsWith("xl/worksheets/") || !path.endsWith(".xml"))) continue;
    const xml = entries.get(path);
    if (xml === undefined) continue;
    signal.throwIfAborted();
    const cells: Cell[] = [];
    const metadata = metadataByPath.get(path) ?? sheetNames[sheets.length];
    const name = metadata ? attribute(metadata, "name") ?? "Sheet1" : `Sheet${sheets.length + 1}`;
    const worksheet = path === selected ? selectedSheet : parseXml(xml);
    const rows = child(worksheet, "sheetData")?.children.filter(node => node.localName === "row") ?? [];
    const records = hasPivots ? pivotRecords(path) : [];
    const tableParts = child(worksheet, "tableParts")?.children.filter(node => node.localName === "tablePart") ?? [];
    if (tableParts.length) {
      const slash = path.lastIndexOf("/"), rels = entries.get(path.slice(0, slash + 1) + "_rels/" + path.slice(slash + 1) + ".rels");
      const relations = rels ? parseXml(rels).children : [];
      for (const part of tableParts) {
        signal.throwIfAborted();
        const relation = relations.find(node => attribute(node, "Id") === attribute(part, "id")
          && attribute(node, "Type")?.endsWith("/table") && attribute(node, "TargetMode") !== "External");
        const target = relation && attribute(relation, "Target");
        const source = target && resolvePath("/" + path.slice(0, slash), target).slice(1);
        const table = source && entries.get(source);
        if (!source || !table) throw new Error("Missing XLSX table definition");
        records.push({ source, kind: "table", disposition: "retained", data: tableData(parseXml(table)) });
        yield;
      }
    }
    const shared = new Map<string, { expression: string; row: number; column: number }>();
    for (const row of rows) {
      signal.throwIfAborted();
      for (const node of row.children) {
        const formula = child(node, "f"), reference = attribute(node, "r");
        if (formula?.text && attribute(formula, "t") === "shared" && reference) {
          shared.set(attribute(formula, "si")!, { expression: "=" + formula.text, ...parseA1(reference) });
        }
      }
      yield;
    }
    for (let r = 0; r < rows.length; r++) {
      const row = rows[r]!;
      let column = 0;
      const nodes = row.children.filter(node => node.localName === "c");
      for (const node of nodes) {
        const reference = attribute(node, "r");
        const position = reference ? parseA1(reference) : { row: Number(attribute(row, "r") ?? r + 1) - 1, column };
        column = position.column + 1;
        const type = attribute(node, "t"), raw = child(node, "v")?.text ?? "";
        let formula: string | undefined;
        if (needsCalculation(node)) {
          const source = child(node, "f")!;
          if (source.text) formula = "=" + source.text;
          else if (attribute(source, "t") === "shared") {
            const master = shared.get(attribute(source, "si")!);
            if (!master) throw new Error("Missing XLSX shared formula master");
            const parsed = parseExpression(master.expression, {
              grammar: excelGrammar,
              maximumDepth: defaultSsconvertLimits.formulaDepth,
              position: { sheet: path, row: master.row, column: master.column }, signal
            });
            if (!parsed.ok) throw new Error("Unsupported XLSX shared formula syntax");
            formula = rewriteReferences(parsed.document, { position: { sheet: path, ...position }, translation: "copy", signal });
          }
        }
        if (formula) {
          const parsed = parseExpression(formula, {
            grammar: excelGrammar, maximumDepth: defaultSsconvertLimits.formulaDepth,
            position: { sheet: path, ...position }, signal
          });
          if (parsed.ok) formula = serializeExpression(parsed.document, gnumericGrammar, false);
        }
        const value: CellValue = type === "inlineStr" ? { kind: "string", value: decodeXlsxString(text(node)) }
          : type === "s" ? { kind: "string", value: strings[Number(raw)] ?? "" }
          : type === "str" ? { kind: "string", value: decodeXlsxString(raw) }
          : raw === "" ? { kind: "blank" }
          : type === "b" ? { kind: "boolean", value: raw === "1" || raw === "true" }
          : type === "e" ? { kind: "error", value: raw }
          : { kind: "number", value: Number(raw) };
        cells.push({ row: position.row, column: position.column, value,
          ...(formula ? { formula, formulaDirty: true } : child(node, "f") ? { cachedResult: value } : {}) });
      }
      yield;
    }
    sheets.push({ id: path, name, cells, unsupportedRecords: records,
      rows: rows.flatMap((row, index) => ["1", "true"].includes(attribute(row, "hidden") ?? "")
        ? [{ index: Number(attribute(row, "r") ?? index + 1) - 1, hidden: true }] : []) });
  }
  const context = { textGeneralNumber: calcTextGeneralNumber, signal, limits: defaultSsconvertLimits, environment: { env: {}, locale: "C", timezone: "UTC" }, own() {} };
  const calculated = yield* recalculateWorkbookSteps({ sheets,
    dateSystem: workbook && ["1", "true", "on"].includes(attribute(child(workbook, "workbookPr") ?? workbook, "date1904") ?? "") ? "1904" : "1900"
  }, context, { force: false, ignoreReferenceLineBreaks: true });
  const refreshed = hasPivots ? yield* refreshXlsxPivotValues({ ...calculated, unsupportedRecords: pivotRecords("xl/workbook.xml") }, context) : calculated;
  const results = new Map<string, CellValue>();
  const before = calculated.sheets.find(sheet => sheet.id === selected);
  for (const [index, cell] of (refreshed.sheets.find(sheet => sheet.id === selected)?.cells ?? []).entries()) {
    if (cell.formula || cell !== before?.cells[index]) results.set(`${cell.row}:${cell.column}`, cell.value);
  }
  return results;
}
