import type { XmlElement } from "@poe-code/safe-fs/xml";
import { parseA1, formatA1, type ImportedValue, type UnsupportedRecord } from "@poe-code/spreadsheet-ast";
import { SsconvertError, type CapabilityContext } from "@poe-code/spreadsheet-engine/contracts";
import { decodeXlsxString } from "@poe-code/spreadsheet-engine/codecs/xlsx-strings";
import type { MetadataNode } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { readXlsxString, themeColors, tint } from "./xlsx-styles.js";
import { writeGnumericRichText } from "@poe-code/spreadsheet-engine/codecs/gnumeric-rich-text";

type SourceNode = XmlElement | MetadataNode;
function nodeName(node: SourceNode): string { return "localName" in node ? node.localName : node.name; }

const gnumericNamespace = "http://www.gnumeric.org/v10.dtd";
function attribute(node: SourceNode | undefined, name: string): string | undefined {
  if (!node) return undefined;
  return "localName" in node ? node.attributes.find(a => !a.namespace && a.localName === name)?.value : node.attributes[name];
}
function element(node: SourceNode | undefined, name: string): SourceNode | undefined {
  return node?.children.find(c => nodeName(c) === name);
}
function numeric(source: string | undefined, fallback: number): number {
  const value = source === undefined ? fallback : Number(source);
  if (!Number.isFinite(value)) throw new SsconvertError("io", "E Invalid XLSX: invalid print number");
  return value;
}
export function gnode(name: string, attributes: Readonly<Record<string, string | number>> = {}, children: readonly ImportedValue[] = [], text = ""): ImportedValue {
  return { name, namespace: gnumericNamespace, attributes: Object.entries(attributes).map(([name, value]) => ({ name, namespace: "", value: String(value) })), children, text };
}
function header(source: string, colors: readonly string[]) {
  const sections = { Left: "", Middle: "", Right: "" }; let current: keyof typeof sections = "Left";
  const runs: ImportedValue[] = [];
  const styles: Record<keyof typeof sections, Record<string, string | number>> = { Left: {}, Middle: {}, Right: {} };
  const fields: Readonly<Record<string, string>> = { P: "PAGE", N: "PAGES", D: "DATE", T: "TIME", A: "TAB", F: "FILE", Z: "PATH" };
  let literal = "";
  const flush = (field?: string) => {
    if (literal) {
      sections[current] += literal;
      runs.push(gnode("Run", { Section: current, ...styles[current] }, [], literal));
      literal = "";
    }
    if (field) {
      sections[current] += `&[${field}]`;
      runs.push(gnode("Run", { Section: current, ...styles[current], Field: field }));
    }
  };
  for (let at = 0; at < source.length; at++) {
    const c = source[at]!;
    if (c !== "&") { literal += c; continue; }
    const next = source[++at];
    if (next === "L" || next === "C" || next === "R") {
      flush(); current = next === "L" ? "Left" : next === "C" ? "Middle" : "Right";
    } else if (next && fields[next]) flush(fields[next]);
    else if (next === "&") literal += "&";
    else if (next === '"' && source.indexOf('"', at + 1) >= 0) {
      const end = source.indexOf('"', at + 1), font = source.slice(at + 1, end), comma = font.indexOf(",");
      const family = comma < 0 ? font : font.slice(0, comma), face = comma < 0 ? "" : font.slice(comma + 1).toLowerCase();
      flush();
      if (family && family !== "-") styles[current].Family = family;
      if (face !== "-") {
        styles[current].Bold = face.includes("bold") ? 1 : 0;
        styles[current].Italic = face.includes("italic") ? 1 : 0;
      }
      at = end;
    } else if (next && next >= "0" && next <= "9") {
      let end = at + 1;
      while (end < source.length && source[end]! >= "0" && source[end]! <= "9") end++;
      const size = Number(source.slice(at, end));
      if (size >= 1 && size <= 409) { flush(); styles[current].Size = size; }
      else literal += "&" + source.slice(at, end);
      at = end - 1;
    } else if (next === "B" || next === "I" || next === "U") {
      flush(); const key = next === "B" ? "Bold" : next === "I" ? "Italic" : "Underline";
      styles[current][key] = styles[current][key] ? 0 : 1;
    } else if (next === "K") {
      const code = source.slice(at + 1, at + 7);
      const digits = (value: string) => [...value].every(c => c >= "0" && c <= "9");
      const themed = code.length === 6 && digits(code.slice(0, 2)) &&
        (code[2] === "+" || code[2] === "-") && digits(code.slice(3));
      const rgb = code.length === 6 && [...code].every(c => "0123456789abcdefABCDEF".includes(c));
      if (themed || rgb) {
        flush();
        styles[current].Color = themed ? tint(colors[Number(code.slice(0, 2))] ?? "000000", Number(code.slice(2)) / 100) : code.toUpperCase();
        at += 6;
      } else literal += "&K";
    } else if (next !== undefined) literal += "&" + next;
    else literal += "&";
  }
  flush();
  return { sections, runs };
}
/** Translate measured sheet metadata into the existing workbook codec model. */
export function readXlsxMetadata(sheet: SourceNode, theme?: SourceNode): readonly UnsupportedRecord[] {
  const records: UnsupportedRecord[] = [];
  const margins = element(sheet, "pageMargins"), setup = element(sheet, "pageSetup"), hf = element(sheet, "headerFooter");
  const options = element(sheet, "printOptions");
  const rowBreaks = element(sheet, "rowBreaks"), colBreaks = element(sheet, "colBreaks");
  {
    // XLSX defaults differ from Gnumeric: omitted headers and footers are blank.
    const print: ImportedValue[] = [];
    for (const [source, target] of [["headings", "titles"], ["gridLines", "grid"], ["horizontalCentered", "hcenter"], ["verticalCentered", "vcenter"]] as const) {
      const value = attribute(options, source);
      if (value !== undefined) print.push(gnode(target, { value: value === "1" || value === "true" ? 1 : 0 }));
    }
    if (margins) print.push(gnode("Margins", {}, ["top", "bottom", "left", "right", "header", "footer"].flatMap(name => {
      const value = attribute(margins, name);
      return value === undefined ? [] : [gnode(name, { Points: numeric(value, 0) * 72, PrefUnit: "mm" })];
    })));
    if (setup) {
      const copyCount = attribute(setup, "copies");
      if (copyCount !== undefined) {
        const copies = numeric(copyCount, 1);
        if (!Number.isInteger(copies) || copies < 0 || copies > 0xffffffff) throw new SsconvertError("io", "E Invalid XLSX: invalid print copies");
        print.push(gnode("copies", { value: copies }));
      }
      const useFirstPage = attribute(setup, "useFirstPageNumber");
      const enabled = useFirstPage === "1" || useFirstPage === "true";
      print.push(gnode("use_first_page_number", { value: enabled ? 1 : 0 }));
      if (enabled || attribute(setup, "firstPageNumber") !== undefined) {
        const firstPage = numeric(attribute(setup, "firstPageNumber"), 1);
        if (!Number.isInteger(firstPage) || firstPage < 0 || firstPage > 0xffffffff) throw new SsconvertError("io", "E Invalid XLSX: invalid first page number");
        print.push(gnode("first_page_number", { value: firstPage }));
      }
      const fit = element(element(sheet, "sheetPr"), "pageSetUpPr");
      print.push(attribute(fit, "fitToPage") === "1" || attribute(fit, "fitToPage") === "true"
        ? gnode("Scale", { type: "fit", rows: numeric(attribute(setup, "fitToHeight"), 1), cols: numeric(attribute(setup, "fitToWidth"), 1) })
        : gnode("Scale", { type: "percentage", percentage: numeric(attribute(setup, "scale"), 100) }));
      for (const [source, target] of [["blackAndWhite", "monochrome"], ["draft", "draft"]] as const) {
        const value = attribute(setup, source); if (value !== undefined) print.push(gnode(target, { value: value === "1" || value === "true" ? 1 : 0 }));
      }
      print.push(gnode("order", {}, [], attribute(setup, "pageOrder") === "overThenDown" ? "r_then_d" : "d_then_r"));
      const orientation = attribute(setup, "orientation");
      if (orientation === "portrait" || orientation === "landscape" || orientation === "default") print.push(gnode("orientation", {}, [], orientation === "default" ? "portrait" : orientation));
      // Other paper codes stay in raw source metadata.
      const papers: Readonly<Record<string, string>> = { "1": "na_letter", "8": "iso_a3", "9": "iso_a4" };
      const paper = papers[attribute(setup, "paperSize") ?? ""];
      if (paper) print.push(gnode("paper", {}, [], paper));
      const commentsPlacement: Readonly<Record<string, string>> = { asDisplayed: "GNM_PRINT_COMMENTS_IN_PLACE", atEnd: "GNM_PRINT_COMMENTS_AT_END", none: "GNM_PRINT_COMMENTS_NONE" };
      const placement = commentsPlacement[attribute(setup, "cellComments") ?? ""];
      if (placement) print.push(gnode("comments", { placement }));
      const errorModes: Readonly<Record<string, string>> = { blank: "GNM_PRINT_ERRORS_AS_BLANK", dash: "GNM_PRINT_ERRORS_AS_DASHES", NA: "GNM_PRINT_ERRORS_AS_NA", displayed: "GNM_PRINT_ERRORS_AS_DISPLAYED" };
      const errors = errorModes[attribute(setup, "errors") ?? ""];
      if (errors) print.push(gnode("errors", { PrintErrorsAs: errors }));
    }
    for (const [source, target] of [["oddHeader", "Header"], ["oddFooter", "Footer"]] as const) {
      const value = element(hf, source);
      const parsed = header(value ? decodeXlsxString(value.text) : "", themeColors(theme));
      print.push(gnode(target, parsed.sections, parsed.runs));
    }
    for (const [source, name] of [[rowBreaks, "hPageBreaks"], [colBreaks, "vPageBreaks"]] as const) if (source) {
      const breaks = source.children.filter(c => nodeName(c) === "brk").map(node => gnode("break", {
        pos: numeric(attribute(node, "id"), 0), type: ["1", "true"].includes(attribute(node, "pt") ?? "") ? "data-slice" : ["1", "true"].includes(attribute(node, "man") ?? "") ? "manual" : "auto" }));
      print.push(gnode(name, { count: breaks.length }, breaks));
    }
    records.push({ source: "Gnumeric_XmlIO:sax", kind: "PrintInformation", disposition: "retained", data: gnode("PrintInformation", {}, print) });
  }
  const filter = element(sheet, "autoFilter");
  const area = attribute(filter, "ref");
  if (filter && area) {
    const fields: ImportedValue[] = [];
    const operators: Readonly<Record<string, string>> = { equal: "eq", notEqual: "ne", greaterThan: "gt", greaterThanOrEqual: "gte", lessThan: "lt", lessThanOrEqual: "lte" };
    for (const column of filter.children.filter(c => nodeName(c) === "filterColumn")) {
      let field: ImportedValue | undefined;
      const index = numeric(attribute(column, "colId"), 0);
      for (const node of column.children) {
        if (nodeName(node) === "customFilters") for (const custom of node.children.filter(c => nodeName(c) === "customFilter")) {
          const value = attribute(custom, "val") ?? ""; const parsed = value.trim() ? Number(value) : NaN;
          // Released Gnumeric's XML writer reverses Value and ValueType attributes.
          field = gnode("Field", { Index: index, Type: "expr", Op0: operators[attribute(custom, "operator") ?? "equal"] ?? "eq",
            Value0: Number.isFinite(parsed) ? 40 : 60, ValueType0: Number.isFinite(parsed) ? String(parsed) : value });
        }
        else if (nodeName(node) === "top10") field = gnode("Field", { Index: index, Type: "bucket",
          top: attribute(node, "top") === "0" || attribute(node, "top") === "false" ? 0 : 1,
          items: attribute(node, "percent") === "1" || attribute(node, "percent") === "true" ? 0 : 1,
          rel_range: 0, count: numeric(attribute(node, "val"), -1) });
      }
      if (field) fields.push(field);
    }
    records.push({ source: "Gnumeric_XmlIO:sax", kind: "Filters", disposition: "retained",
      data: gnode("Filters", {}, [gnode("Filter", { Area: area }, fields)]) });
  }
  const view = element(element(sheet, "sheetViews"), "sheetView");
  if (view) {
    const topLeft = attribute(view, "topLeftCell") ?? "A1";
    const pane = element(view, "pane");
    const layout: ImportedValue[] = [];
    if (pane && attribute(pane, "state") === "frozen") {
      const position = parseA1(topLeft);
      layout.push(gnode("FreezePanes", { FrozenTopLeft: topLeft, UnfrozenTopLeft: formatA1(
        position.row + numeric(attribute(pane, "ySplit"), 0), position.column + numeric(attribute(pane, "xSplit"), 0)) }));
    }
    records.push({ source: "Gnumeric_XmlIO:sax", kind: "SheetLayout", disposition: "retained",
      data: gnode("SheetLayout", { TopLeft: pane && attribute(pane, "state") === "frozen" ? attribute(pane, "topLeftCell") ?? topLeft : topLeft }, layout) });
  }
  return records;
}

export function readXlsxComments(comments: XmlElement, context: CapabilityContext, drawings: readonly XmlElement[] = []): UnsupportedRecord {
  const printing = new Map<string, number | undefined>();
  const excel = "urn:schemas-microsoft-com:office:excel";
  for (const drawing of drawings) for (const shape of drawing.children) {
    context.signal.throwIfAborted();
    if (shape.namespace !== "urn:schemas-microsoft-com:vml" || shape.localName !== "shape") continue;
    for (const data of shape.children) {
      if (data.namespace !== excel || data.localName !== "ClientData" || attribute(data, "ObjectType") !== "Note") continue;
      const fields = data.children.filter(n => n.namespace === excel);
      const rowText = fields.find(n => n.localName === "Row")?.text.trim(), columnText = fields.find(n => n.localName === "Column")?.text.trim();
      if (!rowText || !columnText) continue;
      const row = Number(rowText), column = Number(columnText);
      if (!Number.isInteger(row) || row < 0 || row >= 1048576 || !Number.isInteger(column) || column < 0 || column >= 16384) continue;
      const key = formatA1(row, column);
      const flags = fields.filter(n => n.localName === "PrintObject");
      const ambiguous = printing.has(key) || flags.length > 1 || fields.filter(n => n.localName === "Row").length > 1 || fields.filter(n => n.localName === "Column").length > 1;
      const value = flags[0]?.text.trim().toLowerCase();
      printing.set(key, ambiguous ? undefined : ["false", "f", "0"].includes(value ?? "") ? 0 : 1);
    }
  }
  const authors = comments.children.find(c => c.localName === "authors")?.children
    .filter(c => c.localName === "author").map(c => decodeXlsxString(c.text)) ?? [];
  const objects: ImportedValue[] = [];
  for (const comment of comments.children.find(c => c.localName === "commentList")?.children ?? []) {
    context.signal.throwIfAborted();
    if (comment.localName !== "comment") continue;
    const ref = attribute(comment, "ref"); if (!ref) continue;
    const position = parseA1(ref.split(":")[0]!);
    const author = authors[numeric(attribute(comment, "authorId"), 0)];
    const text = readXlsxString(comment.children.find(c => c.localName === "text"), context);
    // The Gnumeric markup codec cannot carry colon-bearing font names.
    // The original comments part retains those rich nodes for XLSX transport.
    const representable = text.richText?.every(run => typeof run.attributes.family !== "string" ||
      !run.attributes.family.includes(":"));
    objects.push(gnode("CellComment", { ObjectBound: ref.split(":")[0]!, ObjectOffset: "1 0 1 0", Direction: 17, Print: printing.get(formatA1(position.row, position.column)) ?? 1,
      ...(author !== undefined ? { Author: author } : {}), Text: text.value,
      ...(text.richText?.length && representable ? { TextFormat: writeGnumericRichText(text.richText) } : {}) }));
  }
  return { source: "Gnumeric_XmlIO:sax", kind: "Objects", disposition: "retained", data: gnode("Objects", {}, objects) };
}
