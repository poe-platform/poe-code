import type { XmlElement } from "@poe-code/safe-fs/xml";
import { SsconvertError, type CapabilityContext } from "@poe-code/spreadsheet-engine/contracts";
import type { ImportedValue, RichTextRun } from "@poe-code/spreadsheet-ast";
import type { MetadataNode } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { xlsxNamespaces } from "./xlsx-schema.js";
import { decodeXlsxString } from "@poe-code/spreadsheet-engine/codecs/xlsx-strings";

const namespace = "http://www.gnumeric.org/v10.dtd";
const knownNamespaces = new Set(Object.values(xlsxNamespaces).flat());
export const xlsxBuiltinFormats: Readonly<Record<number, string>> = {
  0: "General", 1: "0", 2: "0.00", 3: "#,##0", 4: "#,##0.00", 9: "0%", 10: "0.00%", 11: "0.00E+00", 12: "# ?/?", 13: "# ??/??",
  14: "[$-f8f2]m/d/yy", 15: "d-mmm-yy", 16: "d-mmm", 17: "mmm-yy", 18: "h:mm AM/PM", 19: "h:mm:ss AM/PM", 20: "h:mm", 21: "h:mm:ss", 22: "m/d/yy h:mm",
  37: "#,##0 ;(#,##0)", 38: "#,##0 ;[Red](#,##0)", 39: "#,##0.00;(#,##0.00)", 40: "#,##0.00;[Red](#,##0.00)", 45: "mm:ss", 46: "[h]:mm:ss", 47: "mmss.0", 48: "##0.0E+0", 49: "@"
};
const palette = ["000000", "FFFFFF", "FF0000", "00FF00", "0000FF", "FFFF00", "FF00FF", "00FFFF", "800000", "008000", "000080", "808000", "800080", "008080", "C0C0C0", "808080", "9999FF", "993366", "FFFFCC", "CCFFFF", "660066", "FF8080", "0066CC", "CCCCFF", "000080", "FF00FF", "FFFF00", "00FFFF", "800080", "800000", "008080", "0000FF", "00CCFF", "CCFFFF", "CCFFCC", "FFFF99", "99CCFF", "FF99CC", "CC99FF", "FFCC99", "3366FF", "33CCCC", "99CC00", "FFCC00", "FF9900", "FF6600", "666699", "969696", "003366", "339966", "003300", "333300", "993300", "993366", "333399", "333333"];
const patterns: Readonly<Record<string, number>> = { none: 0, solid: 1, darkGray: 2, mediumGray: 3, lightGray: 4, gray125: 5, gray0625: 6, darkHorizontal: 7, darkVertical: 8, darkUp: 9, darkDown: 10, darkGrid: 11, darkTrellis: 12, lightHorizontal: 13, lightVertical: 14, lightDown: 15, lightUp: 16, lightGrid: 17, lightTrellis: 18 };
const borderStyles: Readonly<Record<string, number>> = { none: 0, thin: 1, medium: 2, dashed: 3, dotted: 4, thick: 5, double: 6, hair: 7, mediumDashed: 8, dashDot: 9, mediumDashDot: 10, dashDotDot: 11, mediumDashDotDot: 12, slantDashDot: 13 };
const underlines: Readonly<Record<string, number>> = { none: 0, single: 1, double: 2, singleAccounting: 3, doubleAccounting: 4 };
interface Style { readonly format?: string; readonly style: Readonly<Record<string, ImportedValue>>; }
type SourceNode = XmlElement | MetadataNode;
function name(node: SourceNode): string { return "localName" in node ? node.localName : node.name; }
function attribute(node: SourceNode | undefined, name: string): string | undefined {
  return !node ? undefined : "localName" in node ? node.attributes.find(a => a.localName === name && !a.namespace)?.value : node.attributes[name];
}
function children(node: XmlElement | undefined, localName: string): XmlElement[];
function children(node: SourceNode | undefined, localName: string): SourceNode[];
function children(node: SourceNode | undefined, localName: string): SourceNode[] {
  return node?.children.filter(c => name(c) === localName && (xlsxNamespaces.XL_NS_SS!.includes(c.namespace) || !knownNamespaces.has(c.namespace) && !c.name.includes(":"))) ?? [];
}
function child(node: XmlElement | undefined, name: string): XmlElement | undefined;
function child(node: SourceNode | undefined, name: string): SourceNode | undefined;
function child(node: SourceNode | undefined, name: string): SourceNode | undefined { return children(node, name)[0]; }
function boolean(value: string | undefined, fallback = false): boolean { return value === undefined ? fallback : ["1", "true", "TRUE", "on", "ON"].includes(value); }
function number(value: string | undefined, fallback = 0): number {
  const result = value === undefined ? fallback : Number(value);
  if (!Number.isFinite(result)) throw new SsconvertError("io", "E Invalid XLSX: invalid style number"); return result;
}
function sourceRecord(node: XmlElement): ImportedValue {
  return { name: node.localName, namespace: node.namespace, attributes: Object.fromEntries(node.attributes.filter(a => a.namespace !== "http://www.w3.org/2000/xmlns/").map(a => [a.name, a.value])), text: node.text, children: node.children.map(sourceRecord) };
}
function record(name: string, attributes: Readonly<Record<string, string | number>>, text = "", children: readonly ImportedValue[] = []): ImportedValue {
  return { name, namespace, attributes: Object.entries(attributes).map(([name, value]) => ({ name, namespace: "", value: String(value) })), text, children };
}
function indexed(index: number): string {
  if (index < 8) return palette[index] ?? "000000";
  if (index === 65) return "FFFFFF"; if (index === 80) return "FFFF00";
  return palette[index - 8] ?? "000000";
}
export { indexed as readXlsxIndexedColor };
export function tint(rgb: string, amount: number): string {
  if (Math.abs(amount) < 0.005) return rgb;
  const r = parseInt(rgb.slice(0, 2), 16), g = parseInt(rgb.slice(2, 4), 16), b = parseInt(rgb.slice(4, 6), 16);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), delta = max - min, sum = max + min;
  let light = Math.trunc((sum * 240 + 255) / 510), saturation = 0, hue = 0;
  if (delta) {
    saturation = light <= 120 ? Math.trunc((delta * 240 + Math.trunc(sum / 2)) / sum) : Math.trunc((delta * 240 + Math.trunc((510 - sum) / 2)) / (510 - sum));
    hue = max === r ? Math.trunc((g - b) * 240 / (6 * delta)) : max === g ? 80 + Math.trunc((b - r) * 240 / (6 * delta)) : 160 + Math.trunc((r - g) * 240 / (6 * delta));
    if (hue < 0) hue += 240; else if (hue >= 240) hue -= 240;
  }
  amount = Math.max(-1, Math.min(1, amount));
  light = Math.trunc(amount < 0 ? light * (1 + amount) : light * (1 - amount) + 240 * amount);
  const hex = (value: number) => (value & 255).toString(16).padStart(2, "0").toUpperCase();
  if (!saturation) return hex(Math.trunc(light * 255 / 240)).repeat(3);
  const m2 = light <= 120 ? Math.trunc((light * (240 + saturation) + 120) / 240) : light + saturation - Math.trunc((light * saturation + 120) / 240), m1 = 2 * light - m2;
  const channel = (h: number): number => {
    if (h < 0) h += 240; if (h > 240) h -= 240;
    const value = h < 40 ? m1 + Math.trunc(((m2 - m1) * h + 20) / 40) : h < 120 ? m2 : h < 160 ? m1 + Math.trunc(((m2 - m1) * (160 - h) + 20) / 40) : m1;
    return Math.trunc((value * 255 + 120) / 240);
  };
  return [channel(hue + 80), channel(hue), channel(hue - 80)].map(hex).join("");
}
export function themeColors(theme: SourceNode | undefined): readonly string[] {
  const scheme = theme?.children.find(c => name(c) === "themeElements")?.children.find(c => name(c) === "clrScheme");
  return ["lt1", "dk1", "lt2", "dk2", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6", "hlink", "folHlink"].map(key => {
    const c = scheme?.children.find(c => name(c) === key)?.children[0];
    return attribute(c, c && name(c) === "sysClr" ? "lastClr" : "val") ?? (key === "lt1" ? "FFFFFF" : "000000");
  });
}
function color(node: SourceNode | undefined, theme: readonly string[], rich = false): string | undefined {
  if (!node) return undefined;
  const rgb = attribute(node, "rgb"), index = attribute(node, "indexed"), themed = attribute(node, "theme");
  let value: string | undefined;
  if (rgb !== undefined) {
    if (rgb.length !== 8 || [...rgb].some(c => !"0123456789abcdefABCDEF".includes(c))) throw new SsconvertError("io", "E Invalid XLSX: invalid style color");
    value = rgb.slice(-6).toUpperCase();
  } else if (index !== undefined) value = indexed(number(index));
  else if (!rich && themed !== undefined) value = theme[number(themed)] ?? "000000";
  else if (rich) value = "000000";
  return value === undefined ? undefined : rich ? value : tint(value, number(attribute(node, "tint")));
}
export { color as readXlsxColor };

function gnumericColor(value: string): string { return [0, 2, 4].map(i => (parseInt(value.slice(i, i + 2), 16) * 257).toString(16).toUpperCase()).join(":"); }

export function readXlsxDifferentialFontColor(dxf: MetadataNode, theme: MetadataNode | undefined): string | undefined {
  const rgb = color(child(child(dxf, "font"), "color"), themeColors(theme));
  return rgb === undefined ? undefined : gnumericColor(rgb);
}

/** Differential solid fills use bgColor, unlike ordinary cell fills. */
export function readXlsxDifferentialFill(dxf: MetadataNode, theme: MetadataNode | undefined): Readonly<Record<string, string | number>> {
  const pattern = child(child(dxf, "fill"), "patternFill");
  if (!pattern) return {};
  const colors = themeColors(theme), fg = color(child(pattern, "fgColor"), colors), bg = color(child(pattern, "bgColor"), colors);
  const shade = patterns[attribute(pattern, "patternType") ?? "solid"] ?? 1, back = shade === 1 ? fg ?? bg : fg;
  return { Shade: shade, ...(back ? { Back: gnumericColor(back) } : {}),
    ...(shade !== 1 && bg ? { PatternColor: gnumericColor(bg) } : {}) };
}

/** Sparse differential properties; omitted properties must not reset earlier styles. */
export function readXlsxDifferentialStyle(dxf: MetadataNode, theme: MetadataNode | undefined): ImportedValue {
  const colors = themeColors(theme), attributes: Record<string, string | number> = { ...readXlsxDifferentialFill(dxf, theme) };
  const font: Record<string, string | number> = {}, borders: ImportedValue[] = [];
  let family = "";
  for (const p of child(dxf, "font")?.children ?? []) {
    const val = attribute(p, "val");
    if (p.name === "name" && val !== undefined) family = decodeXlsxString(val);
    else if (p.name === "sz") font.Unit = number(val);
    else if (p.name === "b") font.Bold = boolean(val, true) ? 1 : 0;
    else if (p.name === "i") font.Italic = boolean(val, true) ? 1 : 0;
    else if (p.name === "strike") font.StrikeThrough = boolean(val, true) ? 1 : 0;
    else if (p.name === "u") font.Underline = underlines[val ?? "single"] ?? 1;
    else if (p.name === "vertAlign") font.Script = val === "superscript" ? 1 : val === "subscript" ? -1 : 0;
    else if (p.name === "color") { const rgb = color(p, colors); if (rgb) attributes.Fore = gnumericColor(rgb); }
  }
  for (const edge of child(dxf, "border")?.children ?? []) {
    if (!["left", "right", "top", "bottom", "vertical", "horizontal"].includes(edge.name)) continue;
    const style = borderStyles[attribute(edge, "style") ?? "none"];
    if (style === undefined) throw new SsconvertError("unsupported-feature", "Unsupported XLSX table border style");
    borders.push(record(edge.name[0]!.toUpperCase() + edge.name.slice(1), { Style: style, Color: gnumericColor(color(child(edge, "color"), colors) ?? "000000") }));
  }
  return record("Style", attributes, "", [record("Font", font, family), record("StyleBorder", {}, "", borders)]);
}

export function readXlsxString(node: XmlElement | undefined, context: CapabilityContext): { value: string; richText?: readonly RichTextRun[] } {
  let value = "", offset = 0; const runs: RichTextRun[] = [];
  for (const item of node?.children ?? []) {
    context.signal.throwIfAborted();
    if (item.localName === "t") { const text = decodeXlsxString(item.text); value += text; offset += new TextEncoder().encode(text).length; }
    if (item.localName !== "r") continue;
    const text = decodeXlsxString(child(item, "t")?.text ?? ""), start = offset; value += text; offset += new TextEncoder().encode(text).length;
    const properties = child(item, "rPr"), attributes: Record<string, ImportedValue> = {};
    for (const p of properties?.children ?? []) {
      const val = attribute(p, "val");
      if (p.localName === "rFont" && val !== undefined) attributes.family = decodeXlsxString(val);
      else if (p.localName === "sz") attributes.size = Math.trunc(Math.max(0, Math.min(1000, number(val))) * 1024);
      else if (p.localName === "b") attributes.bold = boolean(val, true) ? 1 : 0;
      else if (p.localName === "i") attributes.italic = boolean(val, true) ? 1 : 0;
      else if (p.localName === "strike") attributes.strikethrough = boolean(val, true) ? 1 : 0;
      else if (p.localName === "u") attributes.underline = val === "double" || val === "doubleAccounting" ? val : val === "none" ? "none" : val === "singleAccounting" ? "low" : "single";
      else if (p.localName === "vertAlign" && val === "subscript") attributes.subscript = 1;
      else if (p.localName === "vertAlign" && val === "superscript") attributes.superscript = 1;
      else if (p.localName === "color") { const rgb = color(p, [], true)!; attributes.color = [rgb.slice(0, 2), rgb.slice(2, 4), rgb.slice(4, 6)].join("x"); }
    }
    // Explicit run properties, even empty ones, remain rich strings in Calc pagination.
    if (properties) runs.push({ start, end: offset, attributes });
  }
  return { value, ...(runs.length ? { richText: runs } : {}) };
}

export async function readXlsxStyles(root: XmlElement | undefined, theme: XmlElement | undefined, context: CapabilityContext): Promise<{ cells: readonly Style[]; normal?: Style | undefined }> {
  if (!root) return { cells: [] };
  if (root.localName !== "styleSheet" || !xlsxNamespaces.XL_NS_SS!.includes(root.namespace)) throw new SsconvertError("io", "E Invalid XLSX: unsupported styleSheet namespace");
  const colors = themeColors(theme), formats = new Map(Object.entries(xlsxBuiltinFormats).map(([id, format]) => [Number(id), format]));
  const explicitFormats = new Set<number>();
  for (const fmt of children(child(root, "numFmts"), "numFmt")) {
    const id = number(attribute(fmt, "numFmtId")), code = attribute(fmt, "formatCode"); if (code === undefined) continue;
    formats.set(id, code);
    explicitFormats.add(id);
  }
  const fonts = children(child(root, "fonts"), "font"), fills = children(child(root, "fills"), "fill"), borders = children(child(root, "borders"), "border");
  const parentXfs = children(child(root, "cellStyleXfs"), "xf");
  type Materialized = { attributes: Record<string, string | number>; font: Record<string, string | number>; family: string; border: ImportedValue[]; borderSource: XmlElement | undefined; readingOrder: number; format: string; explicitFormat: boolean };
  function materialize(xf: XmlElement, parent?: Materialized): Materialized {
    context.signal.throwIfAborted();
    const result: Materialized = { explicitFormat: attribute(xf, "numFmtId") === undefined ? parent?.explicitFormat ?? false : explicitFormats.has(number(attribute(xf, "numFmtId"))), attributes: { HAlign: "GNM_HALIGN_GENERAL", VAlign: "GNM_VALIGN_BOTTOM", WrapText: 0, ShrinkToFit: 0, Rotation: 0, Shade: 0, Indent: 0, Locked: 1, Hidden: 0, Fore: "0:0:0", Back: "FFFF:FFFF:FFFF", PatternColor: "0:0:0", ...parent?.attributes }, font: { Unit: 10, Bold: 0, Italic: 0, Underline: 0, StrikeThrough: 0, Script: 0, ...parent?.font }, family: parent?.family ?? "Sans", border: [], borderSource: parent?.borderSource, readingOrder: number(attribute(child(xf, "alignment"), "readingOrder"), parent?.readingOrder ?? 0), format: (attribute(xf, "numFmtId") === undefined ? undefined : formats.get(number(attribute(xf, "numFmtId")))) ?? parent?.format ?? "General" };
    const fontId = attribute(xf, "fontId"), font = fontId === undefined ? undefined : fonts[number(fontId)];
    if (font) delete result.font.Charset;
    for (const p of font?.children ?? []) {
      const val = attribute(p, "val");
      if (p.localName === "name" && val !== undefined) result.family = decodeXlsxString(val);
      else if (p.localName === "charset" && val !== undefined) result.font.Charset = val;
      else if (p.localName === "sz") result.font.Unit = number(val);
      else if (p.localName === "b") result.font.Bold = boolean(val, true) ? 1 : 0;
      else if (p.localName === "i") result.font.Italic = boolean(val, true) ? 1 : 0;
      else if (p.localName === "strike") result.font.StrikeThrough = boolean(val, true) ? 1 : 0;
      else if (p.localName === "u") result.font.Underline = underlines[val ?? "single"] ?? 1;
      else if (p.localName === "vertAlign") result.font.Script = val === "superscript" ? 1 : val === "subscript" ? -1 : 0;
      else if (p.localName === "color") { const rgb = color(p, colors); if (rgb) result.attributes.Fore = gnumericColor(rgb); }
    }
    const fillId = attribute(xf, "fillId"), fill = fillId === undefined ? undefined : fills[number(fillId)], pattern = child(fill, "patternFill");
    if (pattern) {
      result.attributes.Shade = patterns[attribute(pattern, "patternType") ?? "solid"] ?? 1;
      const fg = color(child(pattern, "fgColor"), colors), bg = color(child(pattern, "bgColor"), colors);
      if (fg) result.attributes.Back = gnumericColor(fg); if (bg) result.attributes.PatternColor = gnumericColor(bg);
    }
    const borderId = attribute(xf, "borderId"), border = borderId === undefined ? parent?.borderSource : borders[number(borderId)];
    result.borderSource = border;
    if (border) {
      // Logical edges override physical edges, even when explicitly empty/none.
      // Only logical edges follow the cell reading order; left/right stay physical.
      const rtl = result.readingOrder === 2;
      for (const [source, target, logical] of [["top", "Top"], ["bottom", "Bottom"], ["left", "Left", rtl ? "end" : "start"], ["right", "Right", rtl ? "start" : "end"]] as const) {
        const edge = (logical ? child(border, logical) : undefined) ?? child(border, source), style = borderStyles[attribute(edge, "style") ?? "none"] ?? 0;
        if (style) result.border.push(record(target, { Style: style, Color: gnumericColor(color(child(edge, "color"), colors) ?? "000000") }));
      }
    }
    const align = child(xf, "alignment");
    if (align) {
      const h: Readonly<Record<string, string>> = { general: "GENERAL", left: "LEFT", center: "CENTER", right: "RIGHT", fill: "FILL", justify: "JUSTIFY", centerContinuous: "CENTER_ACROSS_SELECTION", distributed: "DISTRIBUTED" };
      const v: Readonly<Record<string, string>> = { top: "TOP", center: "CENTER", bottom: "BOTTOM", justify: "JUSTIFY", distributed: "DISTRIBUTED" };
      const rotation = number(attribute(align, "textRotation"));
      Object.assign(result.attributes, { HAlign: "GNM_HALIGN_" + (h[attribute(align, "horizontal") ?? "general"] ?? "GENERAL"), VAlign: "GNM_VALIGN_" + (v[attribute(align, "vertical") ?? "bottom"] ?? "BOTTOM"), WrapText: boolean(attribute(align, "wrapText")) ? 1 : 0, ShrinkToFit: boolean(attribute(align, "shrinkToFit")) ? 1 : 0, Rotation: rotation === 255 ? -1 : rotation > 90 ? 450 - rotation : rotation, Indent: number(attribute(align, "indent")) });
    }
    const protection = child(xf, "protection"); if (protection) Object.assign(result.attributes, { Locked: boolean(attribute(protection, "locked"), true) ? 1 : 0, Hidden: boolean(attribute(protection, "hidden"), true) ? 1 : 0 });
    return result;
  }
  const parents = parentXfs.map(xf => materialize(xf));
  function style(xf: XmlElement, result: Materialized): Style {
    return { format: result.format, style: { xlsx: sourceRecord(xf), xlsxExplicitNumberFormat: result.explicitFormat, gnumeric: record("Style", result.attributes, "", [record("Font", result.font, result.family), ...(result.border.length ? [record("StyleBorder", {}, "", result.border)] : [])]) } };
  }
  const cells = children(child(root, "cellXfs"), "xf").map(xf => {
    const parentId = attribute(xf, "xfId"), result = materialize(xf, parentId === undefined ? undefined : parents[number(parentId)]);
    return style(xf, result);
  });
  const normal = children(child(root, "cellStyles"), "cellStyle").find(node => attribute(node, "builtinId") === "0" || attribute(node, "name") === "Normal");
  const normalXf = normal && parentXfs[number(attribute(normal, "xfId"))];
  const normalStyle = normalXf ? materialize(normalXf) : undefined;
  if (normalStyle) normalStyle.attributes.Format = normalStyle.format;
  return { cells, normal: normalXf && normalStyle ? style(normalXf, normalStyle) : cells[0] };
}
