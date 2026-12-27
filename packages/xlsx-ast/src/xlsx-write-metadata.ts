import { parseExpression } from "@poe-code/spreadsheet-engine/formulas/parser";
import { excelGrammar } from "@poe-code/spreadsheet-engine/formulas/conventions";
import { quoteFormulaString } from "@poe-code/spreadsheet-engine/formulas/serialization";
import { writeXlsxControls, type ControlPart } from "./xlsx-controls.js";
import { writeMetadataXml } from "./xlsx-cell-metadata.js";
import { readCommentGeometry } from "./comment-geometry.js";
import type { CapabilityContext } from "@poe-code/spreadsheet-engine/contracts";
import { parseA1, formatA1, type Sheet, type Workbook, type Cell, type UnsupportedRecord } from "@poe-code/spreadsheet-ast";
import { SsconvertError } from "@poe-code/spreadsheet-engine/contracts";
import type { createXlsxStyles } from "./xlsx-write-styles.js";
import { escapeXlsx, metadataNode, writeRichString, type ElementWriter, type MetadataNode } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { decodeXlsxString, encodeXlsxString } from "@poe-code/spreadsheet-engine/codecs/xlsx-strings";
import { gnumericNumber } from "@poe-code/spreadsheet-engine/codecs/gnumeric-number";
import { writeXlsxSheetSettings } from "./xlsx-sheet-settings.js";
import { readGnumericRichText } from "@poe-code/spreadsheet-engine/codecs/gnumeric-rich-text";

function child(node: MetadataNode | undefined, name: string): MetadataNode | undefined { return node?.children.find(n => n.name === name); }
export async function writeXlsxSheetMetadata(sheet: Sheet, number: number, xml: ElementWriter, context: CapabilityContext, namespace: string,
  formula: (source: string, sheet: Sheet, row: number, column: number, context: CapabilityContext) => string,
  styles: ReturnType<typeof createXlsxStyles>, charge: (amount?: number) => void, sourceCells?: AsyncIterable<Cell>, axisOutline?: { rows: number; columns: number }, columnWidthPoints?: number) {
  const records = (sheet.unsupportedRecords ?? []).map(record => ({ record, node: metadataNode(record.data, charge) }));
  const settings = await writeXlsxSheetSettings(sheet, records, xml, context, namespace, charge, axisOutline, columnWidthPoints);
  const pi = records.find(r => r.record.kind === "PrintInformation")?.node;
  let print = settings.print;
  let filters = "", rules = "", conditionalRules = "", extensions = "";
  const parts: ControlPart[] = [];
  const handled = new Set(["PrintInformation", "SheetLayout", "Styles", "tableParts", "pivotTableDefinition"]);
  const render = (node: MetadataNode, root = false): string => {
    charge();
    if (node.namespace !== namespace || Object.keys(node.attributes).some(name => name === "xmlns" || name.includes(":") && name !== "xml:space"))
      throw new SsconvertError("unsupported-feature", "Unsupported ssconvert feature: XLSX metadata namespace or relationship");
    return xml(node.name, root ? { ...node.attributes, xmlns: namespace } : node.attributes, escapeXlsx(node.text) + node.children.map(child => render(child)).join(""));
  };
  // Horizontal lines divide rows; vertical lines divide columns. Gnumeric's
  // XLSX importer reverses these despite its XML and print consumers' semantics.
  for (const [gnm, name, max] of [["hPageBreaks", "rowBreaks", 16383], ["vPageBreaks", "colBreaks", 1048575]] as const) {
    handled.add(name);
    const breaks = child(pi, gnm);
    if (!breaks || breaks.children.length === 0) continue;
    const raw = records.find(r => r.record.kind === name && r.node?.namespace === namespace)?.node;
    const original = raw?.children.filter(n => { charge(); return n.name === "brk"; });
    const retained = new Map<string, MetadataNode | undefined>();
    for (const source of original ?? []) {
      charge();
      const type = ["1", "true"].includes(source.attributes.pt ?? "") ? "data-slice" : ["1", "true"].includes(source.attributes.man ?? "") ? "manual" : "auto";
      const key = `${Number(source.attributes.id ?? 0)}:${type}`;
      // An edited list cannot identify which duplicate owns source-only bounds.
      retained.set(key, retained.has(key) ? undefined : source);
    }
    const unchanged = original?.length === breaks.children.length && breaks.children.every((b, index) => {
      charge();
      const source = original[index]!;
      const type = ["1", "true"].includes(source.attributes.pt ?? "") ? "data-slice" : ["1", "true"].includes(source.attributes.man ?? "") ? "manual" : "auto";
      return b.name === "break" && Number(b.attributes.pos) === Number(source.attributes.id ?? 0) && b.attributes.type === type;
    });
    // Bounds and explicit flag spellings are source-only metadata. Retain them
    // only while their normalized projection matches the caller's current edits.
    if (raw && unchanged) print += render(raw);
    else print += xml(name, { count: breaks.children.length }, breaks.children.map(b => {
      charge();
      const source = retained.get(`${Number(b.attributes.pos)}:${b.attributes.type}`);
      return source ? render(source) : xml("brk", {
        id: Number(b.attributes.pos), max, man: b.attributes.type === "manual" ? 1 : undefined,
        pt: b.attributes.type === "data-slice" ? 1 : undefined });
    }).join(""));
  }
  const rawFilter = records.find(r => r.record.kind === "autoFilter")?.node;
  if (rawFilter) {
    filters = render(rawFilter);
    // The normalized Filters record projects the raw autoFilter exported above.
    handled.add("Filters");
  } else {
    let selected = false;
    const operators = new Map([["eq", "equal"], ["ne", "notEqual"], ["gt", "greaterThan"], ["gte", "greaterThanOrEqual"], ["lt", "lessThan"], ["lte", "lessThanOrEqual"]]);
    const boolean = (value: string | undefined, fallback: boolean) => value === undefined ? fallback : value !== "0" && value.toLowerCase() !== "false";
    for (const { node, record } of records) if (record.kind === "Filters") {
      handled.add("Filters");
      for (const filter of node?.children ?? []) {
        charge();
        if (selected) {
          await context.diagnostic?.({ code: "xlsx-write-loss", severity: "warning", message: `XLSX writer does not export sheet '${sheet.name}' additional filter '${filter.attributes.Area ?? ""}'` });
          continue;
        }
        selected = true;
        const area = filter.attributes.Area ?? "", endpoints = area.split(":");
        if (endpoints.length > 2) throw new SsconvertError("unsupported-feature", "Unsupported ssconvert feature: XLSX filter area");
        const first = parseA1(endpoints[0]!), last = parseA1(endpoints[1] ?? endpoints[0]!);
        const width = Math.abs(last.column - first.column) + 1;
        const fields = new Map<number, MetadataNode>();
        for (const field of filter.children) { charge(); fields.set(Number(field.attributes.Index ?? 0), field); }
        let columns = "";
        for (const [index, field] of [...fields].sort((a, b) => { charge(); return a[0] - b[0]; })) {
          charge(); const a = field.attributes, type = a.Type?.toLowerCase(); let content = "", warned = false;
          if (Number.isSafeInteger(index) && index >= 0 && index < width) {
            if (type === "bucket") {
              const items = boolean(a.items, true), relative = boolean(a.rel_range, true), count = Number(a.count ?? 10);
              if (Number.isFinite(count) && (items || relative)) content = xml("top10", {
                val: gnumericNumber(Math.max(0, Math.min(items ? 1000000000 : 100, items ? Math.floor(count) : count))),
                top: boolean(a.top, true) ? undefined : 0, percent: items ? undefined : 1 });
            } else if (type === "blanks") content = xml("filters", { blank: 1 });
            // The native XML reader recognizes noblanks; its own writer spells nonblanks.
            else if (type === "noblanks") content = xml("customFilters", {}, xml("customFilter", { operator: "notEqual", val: " " }));
            else if (type === "expr") {
              const expressions: string[] = [];
              for (const suffix of ["0", "1"]) {
                charge(); const operator = operators.get(a["Op" + suffix]?.toLowerCase() ?? ""), code = a["Value" + suffix];
                // Native Gnumeric XML intentionally stores type in ValueN and text in ValueTypeN.
                const source = a["ValueType" + suffix]; let value: string | undefined;
                if (operator && source !== undefined) {
                  if (code === "60") value = source;
                  else if ((code === "30" || code === "40") && source.trim() && Number.isFinite(Number(source))) value = gnumericNumber(Number(source));
                  else if (code === "20" && ["TRUE", "FALSE"].includes(source.toUpperCase())) value = source.toUpperCase();
                  else if (code === "50" && ["#NULL!", "#DIV/0!", "#VALUE!", "#REF!", "#NAME?", "#NUM!", "#N/A"].includes(source)) value = source;
                }
                if (value !== undefined) expressions.push(xml("customFilter", { operator, val: value }));
                else if (suffix === "0" || a.Op1 !== undefined || a.Value1 !== undefined || a.ValueType1 !== undefined) {
                  await context.diagnostic?.({ code: "xlsx-write-loss", severity: "warning", message: `XLSX writer does not export sheet '${sheet.name}' filter field '${index}' expression '${suffix}'` });
                  warned = true;
                  if (suffix === "0") break;
                }
              }
              // The native OOXML writer emits and=true for every dual condition, ignoring IsAnd.
              if (expressions.length && operators.has(a.Op0?.toLowerCase() ?? "")) content = xml("customFilters", { and: expressions.length > 1 ? "true" : undefined }, expressions.join(""));
            }
          }
          if (content) columns += xml("filterColumn", { colId: index }, content);
          else if (!warned) await context.diagnostic?.({ code: "xlsx-write-loss", severity: "warning", message: `XLSX writer does not export sheet '${sheet.name}' filter field '${a.Index ?? "0"}' type '${a.Type ?? ""}'` });
        }
        filters = xml("autoFilter", { ref: filter.attributes.Area }, columns);
      }
    }
  }
  const objects = records.find(r => r.record.kind === "Objects")?.node;
  if (objects) {
    const comments = objects.children.filter(n => n.name === "CellComment" || n.name === "GnmCellComment");
    const authors = [...new Set(comments.flatMap(n => n.attributes.Author === undefined ? [] : [n.attributes.Author]))];
    const originalComments = child(records.find(r => r.record.kind === "comments")?.node, "commentList");
    let originalIndexes: Map<string, number> | undefined;
    const commentText = (comment: MetadataNode): string => {
      const value = comment.attributes.Text ?? "";
      if (comment.attributes.TextFormat === undefined) {
        if (!originalIndexes && originalComments) {
          originalIndexes = new Map();
          for (const [index, node] of originalComments.children.entries()) {
            const ref = node.attributes.ref;
            if (ref !== undefined && !originalIndexes.has(ref)) originalIndexes.set(ref, index);
          }
        }
        const index = originalIndexes?.get(comment.attributes.ObjectBound?.split(":")[0] ?? "A1");
        // Preserve first-match semantics and the original search's operation charge.
        charge(index === undefined ? originalComments?.children.length ?? 0 : index + 1);
        const original = index === undefined ? undefined : originalComments!.children[index];
        const text = child(original, "text"); let decoded = "", requiresOriginal = false;
        for (const portion of text?.children ?? []) {
          charge();
          if (portion.name === "t") decoded += decodeXlsxString(portion.text);
          else if (portion.name === "r") {
            decoded += decodeXlsxString(child(portion, "t")?.text ?? "");
            const font = decodeXlsxString(child(child(portion, "rPr"), "rFont")?.attributes.val ?? "");
            requiresOriginal ||= font.includes(":") || font.includes("]");
          }
        }
        if (text && requiresOriginal && decoded === value) return render(text);
      }
      return xml("text", {}, writeRichString(value, readGnumericRichText(comment.attributes.TextFormat, charge), xml, charge, "comment"));
    };
    if (comments.length) parts.push({ name: `comments${number}.xml`, relation: "comments", type: "application/vnd.openxmlformats-officedocument.spreadsheetml.comments+xml",
      content: xml("comments", { xmlns: namespace }, xml("authors", {}, authors.map(a => xml("author", {}, escapeXlsx(encodeXlsxString(a)))).join("")) + xml("commentList", {}, comments.map(comment =>
        xml("comment", { ref: comment.attributes.ObjectBound?.split(":")[0] ?? "A1", authorId: comment.attributes.Author === undefined ? undefined : authors.indexOf(comment.attributes.Author) },
          commentText(comment))).join(""))) });
    const geometries = readCommentGeometry(records.map(r => r.node), charge);
    if (comments.length) parts.push({ name: `drawings/vmlDrawing${number}.vml`, relation: "vmlDrawing", type: "application/vnd.openxmlformats-officedocument.vmlDrawing",
      content: xml("xml", { "xmlns:v": "urn:schemas-microsoft-com:vml", "xmlns:o": "urn:schemas-microsoft-com:office:office", "xmlns:x": "urn:schemas-microsoft-com:office:excel" },
        xml("v:shapetype", { id: "_x0000_t202" }) + comments.map((comment, index) => {
          const position = parseA1(comment.attributes.ObjectBound?.split(":")[0] ?? "A1");
          const retained = position && (!comment.attributes.ObjectOffset || comment.attributes.ObjectOffset === "1 0 1 0")
            ? geometries.get(`${position.row}:${position.column}`) : undefined;
          const style = { position: "absolute", "margin-left": `${((position.column + 1) * 48).toFixed(2)}pt`,
            "margin-top": `${(position.row * 12.75).toFixed(2)}pt`, width: "0.00pt", height: "0.00pt", "z-index": String(index + 1), visibility: "hidden", ...retained?.style };
          return xml("v:shape", { type: "#_x0000_t202", fillcolor: "#ffffc0", style: Object.entries(style).map(([key, value]) => `${key}:${value};`).join("") },
            xml("x:ClientData", { ObjectType: "Note" }, xml("x:Anchor", {}, retained?.anchor ?? `${position.column + 1}, 15, ${position.row}, 10, ${position.column + 3}, 15, ${position.row + 4}, 4`) +
              (retained ? retained.flags.map(flag => xml(`x:${flag.name}`, {}, escapeXlsx(flag.text))).join("") : xml("x:MoveWithCells") + xml("x:SizeWithCells") + xml("x:AutoFill", {}, "False")) +
              xml("x:PrintObject", {}, ["0", "false", "f"].includes((comment.attributes.Print ?? "1").toLowerCase()) ? "False" : "True") +
              xml("x:Row", {}, String(position.row)) + xml("x:Column", {}, String(position.column))));
        }).join("")) });
    if (objects.children.every(n => ["CellComment", "GnmCellComment"].includes(n.name))) handled.add("Objects");
  }
  const controlRecord = sheet.unsupportedRecords?.find(record => record.kind === "formControls");
  const controls = writeXlsxControls(controlRecord, number, parts, xml, context, charge);
  const regions = records.find(r => r.record.kind === "Styles")?.node?.children ?? [];
  let validations = ""; let validationCount = 0, conditionalPriority = 0;
  const extended = "http://schemas.microsoft.com/office/spreadsheetml/2009/9/main";
  const excel = "http://schemas.microsoft.com/office/excel/2006/main";
  const renderIconSets = (node: MetadataNode, parentNamespace: string): string | undefined => {
    charge();
    const names = node.namespace === namespace ? ["ext"] : node.namespace === extended
      ? ["conditionalFormattings", "conditionalFormatting", "cfRule", "iconSet", "cfvo", "cfIcon"]
      : node.namespace === excel ? ["f", "sqref"] : [];
    if (!names.includes(node.name) || Object.keys(node.attributes).some(name => name === "xmlns" || name.includes(":"))
      || Object.values(node.attributeNamespaces ?? {}).some(Boolean)
      || node.name === "cfRule" && node.attributes.type !== "iconSet") return undefined;
    let content = escapeXlsx(node.text);
    for (const child of node.children) {
      const rendered = renderIconSets(child, node.namespace);
      if (rendered === undefined) return undefined;
      content += rendered;
    }
    if (node.name === "cfRule") {
      const priority = Number(node.attributes.priority);
      if (Number.isSafeInteger(priority) && priority > 0) conditionalPriority = Math.max(conditionalPriority, priority);
    }
    return xml(node.name, { ...node.attributes, ...(node.namespace === parentNamespace ? {} : { xmlns: node.namespace }) }, content);
  };
  const retainedExtensions = new Set<UnsupportedRecord>();
  for (const { record, node } of records) if (record.kind === "extLst" && node?.namespace === namespace && !Object.keys(node.attributes).length) {
    let complete = true;
    for (const extension of node.children) {
      const rendered = extension.name === "ext" && extension.namespace === namespace
        && extension.attributes.uri?.toLowerCase() === "{78c0d931-6437-407d-a8ee-f0aad7539e65}"
        ? renderIconSets(extension, namespace) : undefined;
      if (rendered === undefined) complete = false;
      else extensions += rendered;
    }
    if (complete) retainedExtensions.add(record);
  }
  // Projected XLSX rules retain their worksheet priorities. Allocate native
  // Gnumeric priorities after those, including any retained XLSX rules.
  for (const region of regions) for (const condition of child(region, "Style")?.children ?? []) {
    charge();
    if (condition.name !== "Condition" || condition.attributes.Priority === undefined) continue;
    const priority = Number(condition.attributes.Priority);
    if (!Number.isSafeInteger(priority) || priority <= 0) throw new SsconvertError("unsupported-feature", "Invalid conditional formatting priority");
    conditionalPriority = Math.max(conditionalPriority, priority);
  }
  for (const { record, node } of records) if (record.kind === "conditionalFormatting") for (const rule of node?.children ?? []) {
    charge();
    const priority = Number(rule.attributes.priority);
    if (Number.isSafeInteger(priority) && priority > 0) conditionalPriority = Math.max(conditionalPriority, priority);
  }
  for (const region of regions) {
    charge(); const a = region.attributes, style = child(region, "Style");
    const row = Number(a.startRow), column = Number(a.startCol);
    const ref = formatA1(row, column) + (a.startRow === a.endRow && a.startCol === a.endCol ? "" : ":" + formatA1(Number(a.endRow), Number(a.endCol)));
    const validation = child(style, "Validation"), input = child(style, "InputMessage");
    if (validation || input) {
      const v = validation?.attributes ?? {};
      const typeNames: Readonly<Record<string, string>> = { AS_INT: "whole", AS_NUMBER: "decimal", IN_LIST: "list", AS_DATE: "date", AS_TIME: "time", TEXT_LENGTH: "textLength", CUSTOM: "custom" };
      const opNames: Readonly<Record<string, string>> = { NOT_BETWEEN: "notBetween", EQUAL: "equal", NOT_EQUAL: "notEqual", LT: "lessThan", GT: "greaterThan", LTE: "lessThanOrEqual", GTE: "greaterThanOrEqual" };
      const typeKey = (v.Type ?? "").slice("GNM_VALIDATION_TYPE_".length), opKey = (v.Operator ?? "").slice("GNM_VALIDATION_OP_".length);
      if (validation && (!Object.hasOwn(typeNames, typeKey) && typeKey !== "ANY" || !Object.hasOwn(opNames, opKey) && !["", "BETWEEN", "NONE"].includes(opKey)))
        await context.diagnostic?.({ code: "xlsx-write-loss", severity: "warning", message: `XLSX writer does not export sheet '${sheet.name}' validation type/operator '${typeKey}/${opKey}'` });
      let content = "";
      for (const [source, target] of [["Expression0", "formula1"], ["Expression1", "formula2"]] as const) {
        const expr = child(validation, source);
        if (!expr) continue;
        let expression = formula(expr.text, sheet, row, column, context);
        if (typeKey === "IN_LIST" && source === "Expression0") {
          const parsed = parseExpression("=" + expr.text, { position: { sheet: sheet.id, row, column }, arrayStringLiterals: true,
            signal: context.signal, maximumDepth: context.limits.formulaDepth, maximumLength: context.limits.inputBytes, maximumNodes: context.limits.workbookNodes ?? Infinity });
          if (parsed.ok && parsed.document.root.kind === "array") {
            const items = parsed.document.root.rows.flat();
            if (items.every(item => item.kind === "literal" && item.value.kind === "string" && !item.value.value.includes(",")))
              expression = quoteFormulaString(items.map(item => item.kind === "literal" && item.value.kind === "string" ? item.value.value : "").join(","), '"', excelGrammar);
          }
        }
        content += xml(target, {}, escapeXlsx(encodeXlsxString(expression)));
      }
      validations += xml("dataValidation", { type: Object.hasOwn(typeNames, typeKey) ? typeNames[typeKey] : undefined,
        operator: Object.hasOwn(opNames, opKey) ? opNames[opKey] : undefined, errorStyle: v.ErrorStyle ?? (v.Style?.endsWith("WARNING") ? "warning" : v.Style?.endsWith("INFO") ? "information" : undefined),
        allowBlank: v.AllowBlank === "1" ? 1 : undefined, showDropDown: validation ? v.UseDropdown === "1" ? 0 : 1 : undefined,
        errorTitle: v.Title === undefined ? undefined : encodeXlsxString(v.Title), error: v.Message === undefined ? undefined : encodeXlsxString(v.Message),
        showInputMessage: v.ShowInputMessage ?? 1, showErrorMessage: v.ShowErrorMessage ?? (v.Style?.endsWith("NONE") ? 0 : 1),
        promptTitle: input?.attributes.Title === undefined ? undefined : encodeXlsxString(input.attributes.Title),
        prompt: input?.attributes.Message === undefined ? undefined : encodeXlsxString(input.attributes.Message), sqref: ref }, content);
      validationCount++;
    }
    const conditions = style?.children.filter(n => n.name === "Condition") ?? [];
    let cf = "";
    for (const condition of conditions) {
      const op = Number(condition.attributes.Operator), overlay = child(condition, "Style");
      if (op < 0 || op > 8 || !overlay) {
        await context.diagnostic?.({ code: "xlsx-conditional-loss", severity: "warning", message: `XLSX writer does not export sheet '${sheet.name}' conditional operator '${op}'` }); continue;
      }
      const operators = ["between", "notBetween", "equal", "notEqual", "greaterThan", "lessThan", "greaterThanOrEqual", "lessThanOrEqual"];
      const missing = Object.keys(overlay.attributes).filter(key => !["Back", "PatternColor", "Shade", "Fore", "HAlign", "VAlign"].includes(key));
      for (const node of overlay.children) {
        if (node.name !== "Font") missing.push(node.name);
        else for (const key of Object.keys(node.attributes)) if (!["Bold", "Italic", "Unit", "Underline"].includes(key)) missing.push("Font." + key);
      }
      if (missing.length) await context.diagnostic?.({ code: "xlsx-conditional-loss", severity: "warning",
        message: `XLSX writer does not export sheet '${sheet.name}' differential style fields '${missing.join(", ")}'` });
      let content = "";
      for (const source of op < 2 ? ["Expression0", "Expression1"] : ["Expression0"]) {
        const expr = child(condition, source); if (expr) content += xml("formula", {}, escapeXlsx(encodeXlsxString(formula(expr.text, sheet, row, column, context))));
      }
      const stopIfTrue = condition.attributes.StopIfTrue ?? "1";
      if (!["0", "1"].includes(stopIfTrue)) throw new SsconvertError("unsupported-feature", "Invalid conditional formatting stopIfTrue");
      cf += xml("cfRule", { type: op === 8 ? "expression" : "cellIs", dxfId: styles.differential(overlay),
        priority: condition.attributes.Priority ?? ++conditionalPriority, stopIfTrue, operator: operators[op] }, content);
    }
    if (cf) conditionalRules += xml("conditionalFormatting", { sqref: ref }, cf);
  }
  if (validationCount) rules += xml("dataValidations", { count: validationCount }, validations);
  for (const { record, node } of records) {
    context.signal.throwIfAborted();
    if (handled.has(record.kind) || settings.handled.has(record) || retainedExtensions.has(record) || record.kind === "autoFilter" || record === controlRecord) continue;
    if (controlRecord && record.kind === "xml" && node?.children.some(child => child.namespace === "urn:schemas-microsoft-com:vml")) continue;
    if (record.source === "Gnumeric_XmlIO:sax" && (record.kind === "Rows" && sheet.rows !== undefined || record.kind === "Cols" && sheet.columns !== undefined)) continue;
    if (record.kind === "ThreadedComments" && node?.namespace === "http://schemas.microsoft.com/office/spreadsheetml/2018/threadedcomments"
      && node.name.split(":").at(-1) === "ThreadedComments") {
      parts.push({ name: `threadedComments/threadedComment${number}-${parts.length + 1}.xml`,
        relation: "http://schemas.microsoft.com/office/2017/10/relationships/threadedComment", type: "application/vnd.ms-excel.threadedcomments+xml",
        content: writeMetadataXml(node, xml, charge) });
      continue;
    }
    if (node?.namespace === namespace && record.kind === "conditionalFormatting") {
      for (const rule of node.children) {
        charge();
        const id = rule.attributes.dxfId;
        if (id !== undefined && (id.trim() === "" || !Number.isInteger(Number(id)) || Number(id) < 0 || Number(id) >= styles.retainedDifferentialCount))
          throw new SsconvertError("unsupported-feature", "Unsupported XLSX differential style reference");
      }
      conditionalRules += render(node); continue;
    }
    if (node?.namespace === namespace && record.kind === "dataValidations") { rules += render(node); continue; }
    if (node?.namespace === namespace && record.kind === "table") {
      const name = `tables/table${number}-${parts.length + 1}.xml`;
      parts.push({ name, relation: "table", type: "application/vnd.openxmlformats-officedocument.spreadsheetml.table+xml",
        content: render(node, true) });
      continue;
    }
    // Retained relationship IDs cannot be copied into a new package without their targets.
    await context.diagnostic?.({ code: "xlsx-write-loss", severity: "warning", message: `XLSX writer does not export sheet '${sheet.name}' record '${record.kind}'` });
  }
  // Gnumeric styles may carry imperative metadata; warn instead of losing it silently.
  for await (const cell of regions.length ? [] : sourceCells ?? sheet.cells) {
    const style = metadataNode(cell.style?.gnumeric, charge);
    for (const node of style?.children ?? []) if (["Validation", "Condition", "Conditions", "InputMessage"].includes(node.name)) {
      await context.diagnostic?.({ code: "xlsx-write-loss", severity: "warning", message: `XLSX writer does not export sheet '${sheet.name}' style '${node.name}'` });
    }
  }
  return { filters, rules: conditionalRules + rules, extensions: extensions ? xml("extLst", {}, extensions) : "", parts, controls, ...settings, print };
}
export function writeXlsxProperties(book: Workbook, xml: ElementWriter) {
  const vt = "http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes";
  const coreFields: Readonly<Record<string, string>> = { "dc:title": "dc:title", "dc:subject": "dc:subject", "dc:description": "dc:description", "meta:initial-creator": "dc:creator",
    "dc:language": "dc:language", "dc:creator": "cp:lastModifiedBy", "meta:print-date": "cp:lastPrinted", "meta:creation-date": "dcterms:created", "dc:date": "dcterms:modified", "meta:editing-cycles": "cp:revision",
    "gsf:category": "cp:category", "cp:contentStatus": "cp:contentStatus", "cp:contentType": "cp:contentType", "dc:keywords": "cp:keywords", "cp:version": "cp:version", "dc:identifier": "dc:identifier" };
  const extendedFields: Readonly<Record<string, readonly [string, "text" | "int" | "bool" | "duration"]>> = {
    "meta:template": ["Template", "text"], "gsf:manager": ["Manager", "text"], "dc:publisher": ["Company", "text"],
    "gsf:page-count": ["Pages", "int"], "gsf:word-count": ["Words", "int"], "gsf:character-count": ["Characters", "int"],
    "gsf:presentation-format": ["PresentationFormat", "text"], "gsf:line-count": ["Lines", "int"], "gsf:paragraph-count": ["Paragraphs", "int"],
    "gsf:slide-count": ["Slides", "int"], "gsf:note-count": ["Notes", "int"], "meta:editing-duration": ["TotalTime", "duration"],
    "gsf:hidden-slide-count": ["HiddenSlides", "int"], "xlsx:MMClips": ["MMClips", "text"], "gsf:scale": ["ScaleCrop", "bool"],
    "gsf:links-dirty": ["LinksUpToDate", "bool"], "gsf:byte-count": ["CharactersWithSpaces", "int"], "xlsx:SharedDoc": ["SharedDoc", "bool"],
    "xlsx:HyperlinkBase": ["HyperlinkBase", "text"], "xlsx:HyperlinksChanged": ["HyperlinksChanged", "bool"], "gsf:security": ["DocSecurity", "int"] };
  const encoder = new TextEncoder();
  const sorted = Object.entries(book.properties ?? {}).map(([key, value]) => ({ key, value, bytes: encoder.encode(key) })).sort((a, b) => {
    for (let index = 0; index < Math.min(a.bytes.length, b.bytes.length); index++) {
      const diff = a.bytes[index]! - b.bytes[index]!; if (diff) return diff;
    }
    return a.bytes.length - b.bytes.length;
  });
  let coreContent = "", extendedContent = "", customContent = "", pid = 29;
  const exportedKeys = new Set<string>();
  for (const { key, value } of sorted) {
    const core = Object.hasOwn(coreFields, key) ? coreFields[key] : undefined;
    const extended = Object.hasOwn(extendedFields, key) ? extendedFields[key] : undefined;
    if (core) {
      const text = Array.isArray(value) && key === "dc:keywords" ? value.join(" ") : typeof value === "string" || typeof value === "number" ? String(value) : undefined;
      if (text !== undefined) { exportedKeys.add(key); coreContent += xml(core, core.startsWith("dcterms:") ? { "xsi:type": "dcterms:W3CDTF" } : {}, escapeXlsx(text)); }
    } else if (extended) {
      let text: string;
      if (extended[1] === "bool") text = typeof value === "string" ? ["true", "yes"].includes(value.toLowerCase()) ? "1" : "0" : value ? "1" : "0";
      else if (extended[1] === "int") text = typeof value === "number" && Number.isInteger(value) ? String(value) : "0";
      else if (extended[1] === "duration" && typeof value === "string") {
        const m = value.indexOf("M"), end = value.indexOf("S", m + 1);
        const minutes = value.startsWith("PT") && m >= 0 ? Number(value.slice(2, m)) : NaN;
        const seconds = end >= 0 ? Number(value.slice(m + 1, end)) : NaN;
        text = Number.isFinite(minutes) && Number.isFinite(seconds) ? String(minutes + (seconds > 29 ? 1 : 0)) : "0";
      } else text = typeof value === "number" || typeof value === "string" ? String(value) : "";
      extendedContent += xml(extended[0], {}, escapeXlsx(text));
      exportedKeys.add(key);
    } else if (key !== "meta:generator" && ["string", "number", "boolean"].includes(typeof value)) {
      const type = typeof value === "boolean" ? "vt:bool" : typeof value === "number" ? "vt:decimal" : "vt:lpwstr";
      customContent += xml("property", { fmtid: "{D5CDD505-2E9C-101B-9397-08002B2CF9AE}", pid: key === "Editor" ? 2 : pid++, name: key }, xml(type, {}, escapeXlsx(String(value))));
      exportedKeys.add(key);
    }
  }
  const app = xml("Properties", { xmlns: "http://schemas.openxmlformats.org/officeDocument/2006/extended-properties", "xmlns:vt": vt },
    xml("Application", {}, "gnumeric") + xml("AppVersion", {}, "1.1261") + extendedContent);
  const core = xml("cp:coreProperties", { "xmlns:cp": "http://schemas.openxmlformats.org/package/2006/metadata/core-properties", "xmlns:dc": "http://purl.org/dc/elements/1.1/",
    "xmlns:dcmitype": "http://purl.org/dc/dcmitype/", "xmlns:dcterms": "http://purl.org/dc/terms/", "xmlns:xsi": "http://www.w3.org/2001/XMLSchema-instance" }, coreContent);
  const custom = xml("Properties", { xmlns: "http://schemas.openxmlformats.org/officeDocument/2006/custom-properties", "xmlns:vt": vt }, customContent);
  return { app, core, custom, exportedKeys };
}
