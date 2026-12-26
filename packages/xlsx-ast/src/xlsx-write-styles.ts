import { SsconvertError } from "@poe-code/spreadsheet-engine/contracts";
import type { Cell, ImportedValue } from "@poe-code/spreadsheet-ast";
import { cellValueFormat } from "@poe-code/spreadsheet-engine/workbook/value-format";
import { escapeXlsx, metadataNode, type ElementWriter, type MetadataNode } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { encodeXlsxString } from "@poe-code/spreadsheet-engine/codecs/xlsx-strings";
import { dateLocales } from "@poe-code/spreadsheet-engine/formatting/date-locale";

// XLSX consumers require hexadecimal LCIDs, not the internal language-country tags.
// Export support does not imply that the local renderer supports that locale's names.
function xlsxNumberFormat(format: string, charge: (amount?: number) => void): string {
  let result = "", quoted = false;
  for (let index = 0; index < format.length; index++) {
    charge(); const c = format[index]!;
    if (!quoted && ["\\", "_", "*"].includes(c)) { result += c + (format[++index] ?? ""); continue; }
    if (c === '"') { quoted = !quoted; result += c; continue; }
    if (quoted || c !== "[") { result += c; continue; }
    let end = index + 1;
    while (end < format.length && format[end] !== "]") { charge(); end++; }
    const tag = format.slice(index + 1, end);
    if (tag.startsWith("$-") && end < format.length) {
      const locale = tag.slice(2).toUpperCase();
      if (locale && [...locale].every(c => "0123456789ABCDEF".includes(c))) result += `[${tag}]`;
      else {
        const lcid = locale === "FR-FR" || locale === "FR" ? "40C" : Object.entries(dateLocales)
          .find(([, value]) => `${value.language}-${value.country}`.toUpperCase() === locale)?.[0];
        if (!lcid) throw new SsconvertError("unsupported-feature", `Unsupported XLSX date locale: ${tag.slice(2)}`);
        result += `[$-${lcid}]`;
      }
    } else result += format.slice(index, end + 1);
    index = end;
  }
  return result;
}

const builtinFormats = new Map<string, number>(Object.entries({ General: 0, "0": 1, "0.00": 2, "#,##0": 3, "#,##0.00": 4,
  "0%": 9, "0.00%": 10, "0.00E+00": 11, "# ?/?": 12, "# ??/??": 13,
  "[$-f8f2]m/d/yy": 14, // Locale-dependent short date; explicit m/d/yy remains custom.
  "d-mmm-yy": 15, "d-mmm": 16, "mmm-yy": 17,
  "h:mm AM/PM": 18, "h:mm:ss AM/PM": 19, "h:mm": 20, "h:mm:ss": 21, "m/d/yy h:mm": 22,
  "#,##0 ;(#,##0)": 37, "#,##0 ;[Red](#,##0)": 38, "#,##0.00;(#,##0.00)": 39, "#,##0.00;[Red](#,##0.00)": 40,
  "mm:ss": 45, "[h]:mm:ss": 46, "mmss.0": 47, "##0.0E+0": 48, "@": 49 }));
const patterns = ["none", "solid", "darkGray", "mediumGray", "lightGray", "gray125", "gray0625", "darkHorizontal", "darkVertical", "darkUp", "darkDown", "darkGrid", "darkTrellis", "lightHorizontal", "lightVertical", "lightDown", "lightUp", "lightGrid", "lightTrellis",
  "lightVertical", "darkHorizontal", "lightGray", "lightGray", "darkGray", "solid"];
function fillPattern(shade: number): string {
  const pattern = patterns[shade];
  if (!Number.isInteger(shade) || pattern === undefined)
    throw new SsconvertError("unsupported-feature", "Unsupported XLSX fill pattern");
  return pattern;
}
const borderStyles = ["none", "thin", "medium", "dashed", "dotted", "thick", "double", "hair", "mediumDashed", "dashDot", "mediumDashDot", "dashDotDot", "mediumDashDotDot", "slantDashDot"];
function rgb(source: string | undefined, fallback: string): string {
  if (!source) return fallback;
  return "FF" + source.split(":").map(c => Math.round(parseInt(c, 16) / 257).toString(16).padStart(2, "0")).join("").toUpperCase();
}
function alignment(value: string | undefined, fallback: string): string {
  if (value === "GNM_HALIGN_CENTER_ACROSS_SELECTION") return "centerContinuous";
  return value === undefined ? fallback : value.toLowerCase().split("_").at(-1) ?? fallback;
}
export function createXlsxStyles(xml: ElementWriter, edition: "2006" | "2008", namespace: string, charge: (amount?: number) => void, retained: readonly MetadataNode[] = [], normal?: MetadataNode, tableStyles?: MetadataNode) {
  const styles: { format: string; node?: MetadataNode }[] = [{ format: normal?.attributes.Format ?? "General", ...(normal ? { node: normal } : {}) }];
  const dxfs: MetadataNode[] = [...retained];
  const differentialIds = new Map<string, number>();
  const keys = new Map<string, number>(); keys.set(JSON.stringify(styles[0]), 0);
  function register(cell: Pick<Cell, "format" | "style"> & Partial<Pick<Cell, "value" | "cachedResult">>, inherited = 0): number {
    charge(); let node = metadataNode(cell.style?.gnumeric, charge) ?? styles[inherited]?.node;
    const value = cell.cachedResult ?? cell.value;
    // ODF hard line breaks display even without automatic wrapping; XLSX requires it.
    if (value?.kind === "string" && value.value.includes("\n") && (node?.attributes.WrapText === undefined || cell.style?.odf !== undefined))
      node = { name: "Style", namespace: "", text: "", children: [], ...node, attributes: { ...node?.attributes, WrapText: "1" } };
    const styleFormat = cell.format ?? node?.attributes.Format ?? node?.children.find(n => n.name === "Format")?.text ?? styles[inherited]?.format ?? "General";
    const format = styleFormat === "General" ? cellValueFormat(cell) ?? styleFormat : styleFormat;
    const entry = { format, ...(node ? { node: { ...node, children: node.children.filter(n => !["HyperLink", "Validation", "Condition", "Conditions", "InputMessage"].includes(n.name)) } } : {}) };
    const key = JSON.stringify(entry); const existing = keys.get(key); if (existing !== undefined) return existing;
    keys.set(key, styles.length); styles.push(entry); return styles.length - 1;
  }
  const custom = new Map<string, number>();
  function numberFormat(format: string): number {
    const builtin = builtinFormats.get(format);
    if (builtin !== undefined) return builtin;
    let id = custom.get(format);
    if (id === undefined) { id = 100 + custom.size; custom.set(format, id); }
    return id;
  }
  function components(style: (typeof styles)[number], comparable = false) {
    charge(); const a = style.node?.attributes ?? {}, f = style.node?.children.find(n => n.name === "Font"), fa = f?.attributes ?? {};
    const font = xml("font", {}, xml("b", { val: Number(fa.Bold ?? 0) }) + xml("i", { val: Number(fa.Italic ?? 0) }) +
      xml("u", { val: ["none", "single", "double", "singleAccounting", "doubleAccounting"][Number(fa.Underline ?? 0)] ?? "none" }) +
      xml("color", { rgb: rgb(a.Fore, "FF000000") }) + xml("name", { val: encodeXlsxString(f?.text || "Sans") }) +
      (fa.Charset === undefined ? "" : xml("charset", { val: fa.Charset })) +
      xml("vertAlign", { val: Number(fa.Script) > 0 ? "superscript" : Number(fa.Script) < 0 ? "subscript" : "baseline" }) +
      xml("sz", { val: Number(fa.Unit ?? 10) }) + xml("strike", { val: Number(fa.StrikeThrough ?? 0) }));
    const shade = Number(a.Shade ?? 0);
    const fill = xml("fill", {}, xml("patternFill", { patternType: fillPattern(shade) }, shade || !comparable && (a.Back !== undefined || a.PatternColor !== undefined)
      ? xml("fgColor", { rgb: rgb(a.Back, "FFFFFFFF") }) + xml("bgColor", { rgb: rgb(a.PatternColor, "FF000000") }) : ""));
    const edges = style.node?.children.find(n => n.name === "StyleBorder")?.children ?? [];
    const border = xml("border", { diagonalUp: edges.some(n => n.name === "Rev-Diagonal") ? 1 : 0, diagonalDown: edges.some(n => n.name === "Diagonal") ? 1 : 0 },
      [["Left", edition === "2006" ? "left" : "start"], ["Right", edition === "2006" ? "right" : "end"], ["Top", "top"], ["Bottom", "bottom"], ["Diagonal", "diagonal"], ["Rev-Diagonal", "diagonal"]].map(([source, target]) => {
        const edge = edges.find(n => n.name === source); if (!edge && target === "diagonal") return "";
        return xml(target!, { style: borderStyles[Number(edge?.attributes.Style ?? 0)] ?? "none" }, xml("color", { rgb: rgb(edge?.attributes.Color, "FFC7C7C7") }));
      }).join(""));
    const properties = xml("alignment", { horizontal: alignment(a.HAlign, "general"), vertical: alignment(a.VAlign, "bottom"),
      wrapText: Number(a.WrapText ?? 0), shrinkToFit: Number(a.ShrinkToFit ?? 0), textRotation: Number(a.Rotation ?? 0) < 0 ? 90 - Number(a.Rotation) : Number(a.Rotation ?? 0), indent: Number(a.Indent ?? 0) }) +
      xml("protection", { locked: Number(a.Locked ?? 1), hidden: Number(a.Hidden ?? 0) });
    return { font, fill, border, properties };
  }
  const comparableKeys = new Map<number, string>();
  function equivalent(left: number, right: number): boolean {
    function key(index: number): string {
      let key = comparableKeys.get(index);
      if (key === undefined) {
        const style = styles[index]!;
        key = JSON.stringify([style.format, components(style, true)]);
        comparableKeys.set(index, key);
      }
      return key;
    }
    charge(); return left === right || key(left) === key(right);
  }
  function serialize(): string {
    for (const style of styles) numberFormat(style.format);
    const fonts: string[] = [], fills = [xml("fill", {}, xml("patternFill", { patternType: "none" })), xml("fill", {}, xml("patternFill", { patternType: "gray125" }))], borders: string[] = [];
    const fontIds = new Map<string, number>(), fillIds = new Map(fills.map((fill, i) => [fill, i])), borderIds = new Map<string, number>();
    const intern = (text: string, array: string[], map: Map<string, number>) => {
      const existing = map.get(text); if (existing !== undefined) return existing;
      map.set(text, array.length); array.push(text); return array.length - 1;
    };
    const xfs: string[] = []; let defaultXf = "";
    for (const [index, style] of styles.entries()) {
      const { font, fill, border, properties } = components(style);
      const attrs = { fontId: intern(font, fonts, fontIds), fillId: intern(fill, fills, fillIds), borderId: intern(border, borders, borderIds), numFmtId: builtinFormats.get(style.format) ?? custom.get(style.format)! };
      if (index === 0) defaultXf = xml("xf", attrs, properties);
      xfs.push(xml("xf", { applyAlignment: 1, applyBorder: 1, applyFont: 1, applyFill: 1, applyNumberFormat: 1, ...attrs, xfId: 0 }, properties));
    }
    return xml("styleSheet", { xmlns: namespace }, (custom.size ? xml("numFmts", { count: custom.size }, [...custom].map(([formatCode, numFmtId]) => xml("numFmt", { formatCode: xlsxNumberFormat(formatCode, charge), numFmtId })).join("")) : "") +
      xml("fonts", { count: fonts.length }, fonts.join("")) + xml("fills", { count: fills.length }, fills.join("")) + xml("borders", { count: borders.length }, borders.join("")) +
      xml("cellStyleXfs", { count: 1 }, defaultXf) + xml("cellXfs", { count: xfs.length }, xfs.join("")) +
      xml("cellStyles", { count: 1 }, xml("cellStyle", { name: "Normal", xfId: 0, builtinId: 0 })) +
      (dxfs.length ? xml("dxfs", { count: dxfs.length }, dxfs.map((node, index) => {
        if (index < retained.length) return render(node);
        const a = node.attributes; let content = "";
        if (a.Back !== undefined || a.PatternColor !== undefined || a.Shade !== undefined) {
          const invert = Number(a.Shade) === 1, foreground = invert ? a.PatternColor : a.Back, background = invert ? a.Back : a.PatternColor;
          content += xml("fill", {}, xml("patternFill", { patternType: a.Shade === undefined ? undefined : fillPattern(Number(a.Shade)) },
            (foreground === undefined ? "" : xml("fgColor", { rgb: rgb(foreground, "FFFFFFFF") })) +
            (background === undefined ? "" : xml("bgColor", { rgb: rgb(background, "FF000000") }))));
        }
        const font = node.children.find(n => n.name === "Font"), fa = font?.attributes ?? {};
        if (font || a.Fore !== undefined) content += xml("font", {}, (font?.text ? xml("name", { val: encodeXlsxString(font.text) }) : "") +
          (fa.Bold === undefined ? "" : xml("b", { val: Number(fa.Bold) })) + (fa.Italic === undefined ? "" : xml("i", { val: Number(fa.Italic) })) +
          (fa.Underline === undefined ? "" : xml("u", { val: ["none", "single", "double", "singleAccounting", "doubleAccounting"][Number(fa.Underline)] ?? "none" })) +
          (fa.Unit === undefined ? "" : xml("sz", { val: Number(fa.Unit) })) + (a.Fore === undefined ? "" : xml("color", { rgb: rgb(a.Fore, "FF000000") })));
        if (a.HAlign !== undefined || a.VAlign !== undefined) content += xml("alignment", {
          horizontal: a.HAlign === undefined ? undefined : alignment(a.HAlign, "general"),
          vertical: a.VAlign === undefined ? undefined : alignment(a.VAlign, "bottom")
        });
        return xml("dxf", {}, content);
      }).join("")) : "") + (tableStyles ? renderTableStyles(tableStyles) : ""));
  }
  function renderTableStyles(node: MetadataNode): string {
    charge();
    if (node.namespace !== namespace || !["tableStyles", "tableStyle", "tableStyleElement"].includes(node.name))
      throw new SsconvertError("unsupported-feature", "Unsupported XLSX table style element");
    const attributes = { ...node.attributes };
    for (const name of Object.keys(attributes)) {
      charge();
      if (name === "xmlns" || name.startsWith("xmlns:"))
        throw new SsconvertError("unsupported-feature", "Unsupported XLSX table style namespace declaration");
      if (!name.includes(":") || name === "xml:space") continue;
      const binding = node.attributeNamespaces?.[name], prefix = name.split(":")[0]!;
      if (!binding || prefix === "xml" || attributes[`xmlns:${prefix}`] && attributes[`xmlns:${prefix}`] !== binding)
        throw new SsconvertError("unsupported-feature", "Unsupported XLSX table style attribute namespace");
      attributes[`xmlns:${prefix}`] = binding;
    }
    return xml(node.name, attributes, escapeXlsx(node.text) + node.children.map(renderTableStyles).join(""));
  }
  function render(node: MetadataNode): string {
    charge();
    if (node.namespace !== namespace || Object.keys(node.attributes).some(name => name === "xmlns" || name.includes(":") && name !== "xml:space"))
      throw new SsconvertError("unsupported-feature", "Unsupported XLSX differential style namespace or relationship");
    return xml(node.name, node.attributes, escapeXlsx(node.text) + node.children.map(render).join(""));
  }
  function differential(node: MetadataNode): number {
    const key = JSON.stringify(node); charge(key.length); const existing = differentialIds.get(key);
    if (existing !== undefined) return existing;
    differentialIds.set(key, dxfs.length); dxfs.push(node); return dxfs.length - 1;
  }
  return { register, equivalent, differential, serialize, numberFormat, retainedDifferentialCount: retained.length };
}
export function styleRecord(style: Readonly<Record<string, ImportedValue>> | undefined): MetadataNode | undefined {
  const node = metadataNode(style?.gnumeric);
  return node?.name === "Style" ? node : undefined;
}
