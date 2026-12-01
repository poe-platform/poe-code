import { odfRangeAddresses, odfStatisticalExpression } from "./odf-statistical.js";
import type { XmlElement } from "@poe-code/safe-fs/xml";
import { formatA1, type ImportedValue, type UnsupportedRecord } from "@poe-code/spreadsheet-ast";
import { SsconvertError } from "@poe-code/spreadsheet-engine/contracts";
import { parseExpression } from "@poe-code/spreadsheet-engine/formulas/parser";
import type { CapabilityContext } from "@poe-code/spreadsheet-engine/contracts";
import { serializeExpression } from "@poe-code/spreadsheet-engine/formulas/serialization";
import { odfGrammar } from "@poe-code/spreadsheet-engine/formulas/conventions";
import { translateOdfHyperlink } from "@poe-code/spreadsheet-engine/codecs/odf-hyperlinks";
import { readOdfScriptPosition } from "./odf-text-position.js";
import { createOdfTextReader } from "./odf-rich-text.js";
import { writeGnumericRichText } from "@poe-code/spreadsheet-engine/codecs/gnumeric-rich-text";

const urn = "urn:oasis:names:tc:opendocument:xmlns:";
const ns = {
  table: [urn + "table:1.0", "http://openoffice.org/2000/table"],
  office: [urn + "office:1.0", "http://openoffice.org/2000/office"],
  text: [urn + "text:1.0", "http://openoffice.org/2000/text"],
  style: [urn + "style:1.0", "http://openoffice.org/2000/style"],
  fo: [urn + "xsl-fo-compatible:1.0", "http://www.w3.org/1999/XSL/Format"],
  svg: [urn + "svg-compatible:1.0", "http://www.w3.org/2000/svg"],
  dc: ["http://purl.org/dc/elements/1.1/"], xlink: ["http://www.w3.org/1999/xlink"],
  gnm: ["http://www.gnumeric.org/odf-extension/1.0"],
  calcext: ["urn:org:documentfoundation:names:experimental:calc:xmlns:calcext:1.0"]
};
function attr(node: XmlElement | undefined, name: string, namespace: keyof typeof ns): string | undefined {
  return node?.attributes.find(a => a.localName === name && ns[namespace].includes(a.namespace))?.value;
}
function gnode(name: string, attributes: Readonly<Record<string, string | number>> = {}, children: readonly ImportedValue[] = [], text = ""): ImportedValue {
  return { name, namespace: "http://www.gnumeric.org/v10.dtd", attributes: Object.entries(attributes).map(([name, value]) => ({ name, namespace: "", value: String(value) })), children, text };
}
function object(value: ImportedValue | undefined): Readonly<Record<string, ImportedValue>> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Readonly<Record<string, ImportedValue>> : undefined;
}
function attributes(value: ImportedValue | undefined): Record<string, string> {
  const source = object(value)?.attributes;
  return Object.fromEntries(Array.isArray(source) ? source.flatMap(a => {
    const v = object(a); return typeof v?.name === "string" && typeof v.value === "string" ? [[v.name, v.value]] : [];
  }) : []);
}
function color(value: string | undefined): string | undefined {
  if (!value?.startsWith("#") || value.length !== 7 || [...value.slice(1)].some(c => !"0123456789abcdefABCDEF".includes(c))) return undefined;
  return [1, 3, 5].map(i => (parseInt(value.slice(i, i + 2), 16) * 257).toString(16).toUpperCase()).join(":");
}
function distance(source: string | undefined): number | undefined {
  if (!source) return undefined;
  const units: Readonly<Record<string, number>> = { cm: 72 / 2.54, mm: 72 / 25.4, in: 72, pt: 1, pc: 12 };
  const unit = units[source.slice(-2)], value = Number(source.slice(0, -2));
  return unit && Number.isFinite(value) && value >= 0 ? value * unit : undefined;
}
export function readOdfAnnotation(node: XmlElement, readText: ReturnType<typeof createOdfTextReader>): Record<string, string> {
  const author = node.children.find(n => n.localName === "creator" && ns.dc.includes(n.namespace))?.text ?? attr(node, "author", "office");
  const text = readText(node);
  // Preserve colon-bearing font names in the original annotation XML.
  const representable = text.richText?.every(run => typeof run.attributes.family !== "string" ||
    !run.attributes.family.includes(":"));
  return { ...(author === undefined ? {} : { Author: author }), Text: text.value,
    ...(text.richText?.length && representable ? { TextFormat: writeGnumericRichText(text.richText) } : {}) };
}
/** Exportable style representation; source XML remains independently retained. */
export function odfCellStyle(node: XmlElement, parent: ImportedValue | undefined, charge: (n?: number) => void, fonts: ReadonlyMap<string, string>): ImportedValue {
  const values: Record<string, string | number> = attributes(parent);
  const parentChildren = object(parent)?.children;
  const inheritedFont = Array.isArray(parentChildren) ? parentChildren.find(c => object(c)?.name === "Font") : undefined;
  const font: Record<string, string | number> = attributes(inheritedFont);
  let family = object(inheritedFont)?.text ?? "Sans";
  const inheritedBorders = Array.isArray(parentChildren) ? object(parentChildren.find(c => object(c)?.name === "StyleBorder"))?.children : undefined;
  const borders = new Map<string, ImportedValue>();
  if (Array.isArray(inheritedBorders)) for (const border of inheritedBorders) {
    const name = object(border)?.name;
    if (typeof name === "string") borders.set(name, border);
  }
  for (const p of node.children) {
    charge(); if (!ns.style.includes(p.namespace) || !p.localName.endsWith("properties")) continue;
    const back = color(attr(p, "background-color", "fo")); if (back) { values.Back = back; values.Shade = 1; }
    const extensionBack = color(attr(p, "background-colour", "gnm")); if (extensionBack) values.Back = extensionBack;
    const extensionPattern = color(attr(p, "pattern-colour", "gnm")); if (extensionPattern) values.PatternColor = extensionPattern;
    const pattern = attr(p, "pattern", "gnm"); if (pattern !== undefined && Number.isInteger(Number(pattern)) && Number(pattern) > 0) values.Shade = Number(pattern);
    const wrap = attr(p, "wrap-option", "fo"); if (wrap !== undefined) values.WrapText = wrap === "wrap" ? 1 : 0;
    const protect = attr(p, "cell-protect", "style"); if (protect !== undefined) { values.Locked = protect.includes("protected") && protect !== "unprotected" ? 1 : 0; if (protect.includes("formula-hidden")) values.Hidden = 1; }
    const fore = color(attr(p, "color", "fo")); if (fore) values.Fore = fore;
    const h = attr(p, "text-align", "fo"), align: Readonly<Record<string, string>> = { start: "LEFT", end: "RIGHT", left: "LEFT", right: "RIGHT", center: "CENTER", justify: "JUSTIFY" };
    if (h && align[h]) values.HAlign = "GNM_HALIGN_" + align[h];
    const v = attr(p, "vertical-align", "style"), vertical: Readonly<Record<string, string>> = { top: "TOP", middle: "CENTER", bottom: "BOTTOM", justify: "JUSTIFY" };
    if (v && vertical[v]) values.VAlign = "GNM_VALIGN_" + vertical[v];
    const rotation = attr(p, "rotation-angle", "style");
    if (rotation !== undefined && Number.isFinite(Number(rotation))) {
      // ODF's clockwise quarter-turn uses 270; consumers use signed degrees.
      values.Rotation = Number(rotation) === 270 ? -90 : Number(rotation);
    }
    const shrink = attr(p, "shrink-to-fit", "style"); if (shrink !== undefined) values.ShrinkToFit = shrink === "true" ? 1 : 0;
    const size = distance(attr(p, "font-size", "fo")); if (size !== undefined) font.Unit = size;
    const weight = attr(p, "font-weight", "fo"); if (weight !== undefined) font.Bold = weight === "bold" || Number(weight) >= 600 ? 1 : 0;
    const italic = attr(p, "font-style", "fo"); if (italic !== undefined) font.Italic = italic === "italic" || italic === "oblique" ? 1 : 0;
    const underline = attr(p, "text-underline-style", "style");
    if (underline !== undefined) {
      const type = attr(p, "text-underline-type", "style");
      const double = type === "double" || attr(p, "text-underline-width", "style") === "bold";
      font.Underline = underline === "none" || type === "none" ? 0
        : (double ? 2 : 1) + (attr(p, "text-underline-placement", "gnm") === "low" ? 2 : 0);
    }
    const strike = attr(p, "text-line-through-style", "style"); if (strike !== undefined) font.StrikeThrough = strike === "none" ? 0 : 1;
    const script = readOdfScriptPosition(attr(p, "text-position", "style"), charge); if (script !== undefined) font.Script = script;
    const fontName = attr(p, "font-name", "style");
    family = attr(p, "font-family", "fo") ?? (fontName ? fonts.get(fontName) ?? fontName : family);
    for (const [side, target] of [["top", "Top"], ["bottom", "Bottom"], ["left", "Left"], ["right", "Right"]] as const) {
      const border = attr(p, "border-" + side, "fo") ?? attr(p, "border", "fo"); if (!border) continue;
      const parts = border.split(" ").filter(Boolean), line = border === "none" ? "none" : parts[1], width = distance(parts[0]), shade = color(parts[2]);
      const type = line === "none" ? 0 : line === "double" ? 6 : line === "dashed" ? 4 : line === "dotted" ? 7 : width !== undefined ? width > 2.5 ? 5 : width > 1 ? 2 : 1 : undefined;
      if (type !== undefined) borders.set(target, gnode(target, { Style: type, Color: shade ?? "0:0:0" }));
    }
  }
  const other = Array.isArray(parentChildren) ? parentChildren.filter(c => !["Font", "StyleBorder"].includes(String(object(c)?.name))) : [];
  return gnode("Style", values, [gnode("Font", font, [], String(family)), ...other,
    ...(borders.size ? [gnode("StyleBorder", {}, [...borders.values()])] : [])]);
}

/** Apply text:a to the effective cell style as well as retained style regions. */
export function odfHyperlinkStyle(cell: XmlElement, parent: ImportedValue | undefined, charge: (n?: number) => void,
  sheetNames: readonly string[]): ImportedValue | undefined {
  let link: ImportedValue | undefined;
  function visit(node: XmlElement) {
    for (const child of node.children) {
      charge(); if (!ns.text.includes(child.namespace)) continue;
      const href = child.localName === "a" ? attr(child, "href", "xlink") : undefined;
      if (href) {
        const type = href.startsWith("http") ? "GnmHLinkURL" : href.startsWith("mail") ? "GnmHLinkEMail" : href.startsWith("file") ? "GnmHLinkExternal" : "GnmHLinkCurWB";
        const target = type === "GnmHLinkCurWB" ? translateOdfHyperlink(href, "import", charge, sheetNames) : href;
        link = gnode("HyperLink", { type, target,
          ...(attr(child, "title", "office") ? { tip: attr(child, "title", "office")! } : {}) });
      }
      visit(child);
    }
  }
  visit(cell);
  if (!link) return undefined;
  const children = object(parent)?.children;
  const inherited = Array.isArray(children) ? children : [];
  const font = inherited.find(child => object(child)?.name === "Font");
  return gnode("Style", { ...attributes(parent), Fore: "0:0:FFFF" }, [
    gnode("Font", { ...attributes(font), Underline: 1 }, [], String(object(font)?.text ?? "")),
    ...inherited.filter(child => !["Font", "HyperLink"].includes(String(object(child)?.name))), link
  ]);
}

/** Metadata effects use the same retained-record path as the other importers. */
export async function odfSheetMetadata(sheet: XmlElement, charge: (n?: number) => void, roots: readonly XmlElement[] = [],
  sheetNames: readonly string[] = [], readText = createOdfTextReader(roots, charge),
  children: (node: XmlElement) => Iterable<XmlElement> | AsyncIterable<XmlElement> = node => node.children, conditionalRegions: readonly ImportedValue[] = [], rowBreaks: readonly number[] = []): Promise<UnsupportedRecord[]> {
  const objects: ImportedValue[] = [], regions: ImportedValue[] = [...conditionalRegions], print: ImportedValue[] = []; let row = 0, column = 0;
  if (rowBreaks.length) print.push(gnode("hPageBreaks", {}, rowBreaks.map(pos => gnode("break", { pos, type: "manual" }))));
  const repeat = (n: XmlElement, name: string) => Number(attr(n, name, "table") ?? "1");
  async function rows(parent: XmlElement) {
    for await (const n of children(parent)) {
      charge(); if (!ns.table.includes(n.namespace)) continue;
      if (["table-row-group", "table-rows", "table-header-rows"].includes(n.localName)) {
        const start = row; await rows(n);
        if (n.localName === "table-header-rows" && row > start) print.push(gnode("repeat_top", { value: `$${start + 1}:$${row}` }));
        continue;
      }
      if (n.localName !== "table-row") continue;
      column = 0;
      for await (const c of children(n)) {
        charge(); if (!ns.table.includes(c.namespace) || !["table-cell", "covered-table-cell"].includes(c.localName)) continue;
        const address = formatA1(row, column);
        for (const annotation of c.children.filter(n => n.localName === "annotation" && ns.office.includes(n.namespace))) {
          objects.push(gnode("CellComment", { ObjectBound: address, ObjectOffset: "1 0 1 0", Direction: 17, Print: 1,
            ...readOdfAnnotation(annotation, readText) }));
        }
        const linkStyle = odfHyperlinkStyle(c, undefined, charge, sheetNames);
        if (linkStyle) regions.push(gnode("StyleRegion", { startRow: row, endRow: row + repeat(n, "number-rows-repeated") - 1,
          startCol: column, endCol: column + repeat(c, "number-columns-repeated") - 1 }, [linkStyle]));
        column += repeat(c, "number-columns-repeated");
      }
      row += repeat(n, "number-rows-repeated");
    }
  }
  await rows(sheet);
  const styleName = attr(sheet, "style-name", "table");
  const containers = roots.flatMap(r => r.children);
  const styles = containers.flatMap(c => c.children).filter(n => ns.style.includes(n.namespace));
  const tableStyle = styles.find(n => n.localName === "style" && attr(n, "name", "style") === styleName);
  const master = styles.find(n => n.localName === "master-page" && attr(n, "name", "style") === attr(tableStyle, "master-page-name", "style"));
  function headerText(node: XmlElement): string {
    charge();
    if (ns.text.includes(node.namespace)) {
      const fields: Readonly<Record<string, string>> = { "sheet-name": "TAB", "page-number": "PAGE", "page-count": "PAGES" };
      const field = fields[node.localName];
      if (field) return "&[" + field + "]";
      if (node.localName === "s") {
        const count = Number(attr(node, "c", "text") ?? "1");
        if (!Number.isSafeInteger(count) || count < 0) throw new SsconvertError("io", "E Invalid OpenDocument: invalid text space count");
        charge(count); return " ".repeat(count);
      }
      if (node.localName === "line-break") return "\n";
      if (["tab", "tab-stop"].includes(node.localName)) return "\t";
    }
    let text = "";
    for (const part of node.content) {
      charge();
      if (part.kind === "text" || part.kind === "cdata") { charge(part.text.length); text += part.text; }
      else if (part.kind === "element" && ns.text.includes(part.namespace)) text += headerText(part);
    }
    return text;
  }
  function paragraphs(node: XmlElement | undefined): string {
    return (node?.children ?? []).filter(n => ns.text.includes(n.namespace) && n.localName === "p").map(headerText).join("\n");
  }
  const layout = styles.find(n => ["page-layout", "page-master"].includes(n.localName) && attr(n, "name", "style") === attr(master, "page-layout-name", "style"));
  const heights = { header: 0, footer: 0 };
  for (const [kind, name] of [["header", "Header"], ["footer", "Footer"]] as const) {
    const content = master?.children.find(n => ns.style.includes(n.namespace) && n.localName === kind);
    const regions = { Left: "", Middle: "", Right: "" };
    if (content && !["false", "0"].includes(attr(content, "display", "style") ?? "")) {
      regions.Middle = paragraphs(content);
      for (const [key, region] of [["Left", "region-left"], ["Middle", "region-center"], ["Right", "region-right"]] as const) {
        const node = content.children.find(n => ns.style.includes(n.namespace) && n.localName === region);
        if (node) regions[key] = paragraphs(node);
      }
      const style = layout?.children.find(n => ns.style.includes(n.namespace) && n.localName === kind + "-style");
      const properties = style?.children.find(n => ns.style.includes(n.namespace) && n.localName === "header-footer-properties");
      const minimum = distance(attr(properties, "min-height", "fo")) ?? 0.75 * 72 / 2.54;
      const fixed = distance(attr(properties, "height", "svg"));
      // XLSX's unformatted header text uses 10pt lines. Regions share vertical space.
      const textHeight = Math.max(...Object.values(regions).map(text => text ? text.split("\n").length * 10 : 0));
      let height = fixed ?? textHeight;
      let gap = distance(attr(properties, kind === "header" ? "margin-bottom" : "margin-top", "fo")) ?? 0;
      if (["true", "1"].includes(attr(properties, "dynamic-spacing", "style") ?? "")) {
        if (fixed === undefined) height = Math.max(minimum, height);
        gap = Math.max(0, gap - Math.max(0, height - minimum));
        heights[kind] = height + gap;
      } else {
        // Calc's minimum includes the gap; a fixed height excludes it.
        heights[kind] = fixed === undefined ? Math.max(minimum, height + gap) : height + gap;
      }
    }
    // Explicit blank records prevent an exporter's default decorations from appearing.
    print.push(gnode(name, regions));
  }
  for (const p of layout?.children ?? []) {
    charge();
    if (!ns.style.includes(p.namespace) || !["page-layout-properties", "properties"].includes(p.localName)) continue;
    const orientation = attr(p, "print-orientation", "style"); if (orientation === "portrait" || orientation === "landscape") print.push(gnode("orientation", {}, [], orientation));
    const width = distance(attr(p, "page-width", "fo")), height = distance(attr(p, "page-height", "fo"));
    if (width !== undefined && height !== undefined && width > 0 && height > 0)
      print.push(gnode("paper", { width: orientation === "landscape" ? height : width, height: orientation === "landscape" ? width : height }));
    const margins: Record<string, number> = {};
    for (const side of ["top", "bottom", "left", "right"]) {
      margins[side] = distance(attr(p, "margin-" + side, "fo") ?? attr(p, "margin", "fo")) ?? 2 * 72 / 2.54;
    }
    margins.header = margins.top!;
    margins.footer = margins.bottom!;
    margins.top! += heights.header;
    margins.bottom! += heights.footer;
    print.push(gnode("Margins", {}, Object.entries(margins).map(([name, Points]) => gnode(name, { Points, PrefUnit: "cm" }))));
    const centering = attr(p, "table-centering", "style");
    if (centering !== undefined) {
      print.push(gnode("hcenter", { value: centering === "horizontal" || centering === "both" ? 1 : 0 }),
        gnode("vcenter", { value: centering === "vertical" || centering === "both" ? 1 : 0 }));
    }
    const pages = attr(p, "scale-to-pages", "style");
    const x = attr(p, "scale-to-X", "style") ?? attr(p, "scale-to-X", "gnm") ?? pages,
      y = attr(p, "scale-to-Y", "style") ?? attr(p, "scale-to-Y", "gnm") ?? pages, scale = attr(p, "scale-to", "style");
    if (x || y) print.push(gnode("Scale", { type: "fit", cols: x ?? "0", rows: y ?? "0" }));
    else if (scale?.endsWith("%")) print.push(gnode("Scale", { type: "percentage", percentage: scale.slice(0, -1) }));
  }
  const records: UnsupportedRecord[] = [];
  for (const [kind, items] of [["Objects", objects], ["Styles", regions], ["PrintInformation", print]] as const) if (items.length)
    records.push({ source: "Gnumeric_XmlIO:sax", kind, disposition: "retained", data: gnode(kind, {}, items) });
  return records;
}

export function odfDatabaseRanges(spreadsheet: XmlElement, sheetName: string, charge: (n?: number) => void): UnsupportedRecord[] {
  const filters: ImportedValue[] = [];
  for (const container of spreadsheet.children.filter(n => n.localName === "database-ranges" && ns.table.includes(n.namespace))) for (const range of container.children) {
    charge(); const address = attr(range, "target-range-address", "table"); if (!address) continue;
    charge(address.length);
    const parsed = parseExpression("=[" + address + "]", { grammar: odfGrammar, position: { sheet: sheetName, row: 0, column: 0 } });
    if (!parsed.ok || parsed.document.root.kind !== "reference") continue;
    const ref = parsed.document.root, first = ref.first, last = ref.last ?? first;
    if (first.workbook || last.workbook || (first.sheet ?? sheetName) !== sheetName || (last.sheet ?? first.sheet ?? sheetName) !== sheetName
      || !first.row || !first.column || !last.row || !last.column) continue;
    const fields: ImportedValue[] = [];
    function conditions(node: XmlElement) {
      for (const c of node.children) {
        charge(); if (!ns.table.includes(c.namespace)) continue;
        if (c.localName === "filter-condition") {
          const operators: Readonly<Record<string, string>> = { "=": "eq", "!=": "ne", "<": "lt", ">": "gt", "<=": "lte", ">=": "gte" };
          const op = operators[attr(c, "operator", "table") ?? "="], value = attr(c, "value", "table") ?? "";
          if (op) fields.push(gnode("Field", { Index: attr(c, "field-number", "table") ?? "0", Type: "expr", Op0: op,
            Value0: attr(c, "data-type", "table") === "number" ? 40 : 60, ValueType0: value }));
        } else if (["filter", "filter-and"].includes(c.localName)) conditions(c);
      }
    }
    conditions(range);
    if (fields.length || attr(range, "display-filter-buttons", "table") === "true") filters.push(gnode("Filter", { Area: formatA1(first.row.value, first.column.value) + ":" + formatA1(last.row.value, last.column.value) }, fields));
  }
  return filters.length ? [{ source: "Gnumeric_XmlIO:sax", kind: "Filters", disposition: "retained", data: gnode("Filters", {}, filters) }] : [];
}

/** Translate range-based Calc rules without materializing their (possibly blank) cells. */
export async function odfConditionalRegions(sheet: XmlElement, sheetName: string,
  resolve: (name: string | undefined) => { readonly format?: string; readonly style: Readonly<Record<string, ImportedValue>> } | undefined,
  context: CapabilityContext, charge: (n?: number) => void,
  children: (node: XmlElement) => Iterable<XmlElement> | AsyncIterable<XmlElement>,
  maps: readonly { startRow: number; endRow: number; startCol: number; endCol: number; maps: readonly XmlElement[] }[] = []): Promise<ImportedValue[]> {
  const regions: ImportedValue[] = [];
  const position = { sheet: sheetName, row: 0, column: 0 };
  const options = { grammar: odfGrammar, position, onWork: charge, signal: context.signal,
    maximumDepth: context.limits.formulaDepth, maximumNodes: context.limits.workbookNodes ?? Infinity,
    maximumLength: context.limits.workbookTextBytes ?? context.limits.outputBytes };
  const loss = async (feature: string) => context.diagnostic?.({ code: "odf-conditional-loss", severity: "warning",
    message: `OpenDocument conditional formatting on sheet '${sheetName}' cannot translate ${feature}` });
  function range(address: string) {
    const parsed = parseExpression("=[" + address + "]", options);
    if (!parsed.ok || parsed.document.root.kind !== "reference") return undefined;
    const first = parsed.document.root.first, last = parsed.document.root.last ?? first;
    if (first.workbook || last.workbook || (first.sheet ?? sheetName) !== sheetName || (last.sheet ?? first.sheet ?? sheetName) !== sheetName
      || !first.row || !last.row || !first.column || !last.column) return undefined;
    return { startRow: Math.min(first.row.value, last.row.value), endRow: Math.max(first.row.value, last.row.value),
      startCol: Math.min(first.column.value, last.column.value), endCol: Math.max(first.column.value, last.column.value) };
  }
  type Bounds = NonNullable<ReturnType<typeof range>>;
  const groups: { ranges: Bounds[]; conditions: XmlElement[]; namespace: "style" | "calcext" }[] = [];
  for await (const container of children(sheet)) {
    if (container.localName !== "conditional-formats" || !ns.calcext.includes(container.namespace)) continue;
    for await (const group of children(container)) {
      charge();
      const address = attr(group, "target-range-address", "calcext") ?? "";
      const ranges = odfRangeAddresses(address, charge).map(range);
      if (!ranges.length || ranges.some(r => !r)) { await loss(`range '${address}'`); continue; }
      const conditions: XmlElement[] = [];
      for await (const condition of children(group)) { charge(); conditions.push(condition); }
      groups.push({ ranges: ranges as Bounds[], conditions, namespace: "calcext" });
    }
  }
  // Calc's extension is authoritative where present; legacy maps remain active
  // outside its ranges. Subtract rectangles without expanding repeated cells.
  const covered = groups.flatMap(group => group.ranges);
  for (const map of maps) {
    let ranges: Bounds[] = [map];
    for (const cover of covered) ranges = ranges.flatMap(r => {
      charge();
      const top = Math.max(r.startRow, cover.startRow), bottom = Math.min(r.endRow, cover.endRow);
      const left = Math.max(r.startCol, cover.startCol), right = Math.min(r.endCol, cover.endCol);
      if (top > bottom || left > right) return [r];
      const remaining: Bounds[] = [];
      if (r.startRow < top) remaining.push({ ...r, endRow: top - 1 });
      if (bottom < r.endRow) remaining.push({ ...r, startRow: bottom + 1 });
      if (r.startCol < left) remaining.push({ startRow: top, endRow: bottom, startCol: r.startCol, endCol: left - 1 });
      if (right < r.endCol) remaining.push({ startRow: top, endRow: bottom, startCol: right + 1, endCol: r.endCol });
      return remaining;
    });
    if (ranges.length) groups.push({ ranges, conditions: [...map.maps], namespace: "style" });
  }
  for (const { ranges, conditions, namespace } of groups) {
    const absoluteRanges = ranges.map(r => `[.$${formatA1(0, r!.startCol).slice(0, -1)}$${r!.startRow + 1}:.$${formatA1(0, r!.endCol).slice(0, -1)}$${r!.endRow + 1}]`);
    const rules = ranges.map(() => [] as ImportedValue[]);
    for (const condition of conditions) {
      charge();
      let value = attr(condition, namespace === "style" ? "condition" : "value", namespace) ?? "";
      if (namespace === "style") {
        if (value.startsWith("of:")) value = value.slice(3);
        if (value.startsWith("cell-content()")) value = value.slice("cell-content()".length).trimStart();
      }
      const operator = ["!=", "<>", "<=", ">=", "=", "<", ">"].find(op => value.startsWith(op));
      const formulaPrefix = ["is-true-formula(", "formula-is("].find(prefix => value.startsWith(prefix));
      let expression = formulaPrefix && value.endsWith(")") ? value.slice(formulaPrefix.length, -1) : undefined;
      const statistical = odfStatisticalExpression(value, absoluteRanges, `[.${formatA1(ranges[0]!.startRow, ranges[0]!.startCol)}]`);
      expression ??= statistical;
      const applied = resolve(attr(condition, "apply-style-name", namespace));
      const overlay = object(applied?.style.gnumeric);
      if (condition.localName !== (namespace === "style" ? "map" : "condition") || !ns[namespace].includes(condition.namespace) || (!operator && expression === undefined) || !overlay) {
        await loss(`rule '${value || condition.localName}'`); continue;
      }
      const baseAddress = attr(condition, "base-cell-address", namespace), base = baseAddress === undefined ? ranges[0] : range(baseAddress);
      if (!base || baseAddress !== undefined && (base.startRow !== base.endRow || base.startCol !== base.endCol)) { await loss(`base '${baseAddress}'`); continue; }
      const parsed = parseExpression("=" + (expression ?? value.slice(operator!.length)), {
        ...options, position: { sheet: sheetName, row: statistical ? ranges[0]!.startRow : base.startRow, column: statistical ? ranges[0]!.startCol : base.startCol }
      });
      if (!parsed.ok) { await loss(`expression '${value}'`); continue; }
      const op = expression !== undefined ? 8 : ({ "=": 2, "!=": 3, "<>": 3, ">": 4, "<": 5, ">=": 6, "<=": 7 } as Record<string, number>)[operator!]!;
      const style = applied?.format ? { ...overlay, attributes: [...(Array.isArray(overlay.attributes) ? overlay.attributes : []),
        { name: "Format", namespace: "", value: applied.format }] } : overlay;
      for (const [index, r] of ranges.entries()) {
        charge();
        const text = serializeExpression({ ...parsed.document, position: { sheet: sheetName, row: r!.startRow, column: r!.startCol } }, odfGrammar, false, true);
        rules[index]!.push(gnode("Condition", { Operator: op }, [gnode("Expression0", {}, [], text), style]));
      }
    }
    for (const [index, r] of ranges.entries()) if (rules[index]!.length)
      regions.push(gnode("StyleRegion", r!, [gnode("Style", {}, rules[index])]));
  }
  return regions;
}
