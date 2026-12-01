import { xlsxHtmlMerge } from "./xlsx-html-merges.js";
import { xlsxHtmlFont, xlsxHtmlCell, xlsxHtmlFill } from "./xlsx-html-font.js";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { resolvePath } from "@poe-code/safe-fs/core";
import { escapeHtmlText } from "./html.js";
import { formatA1 } from "@poe-code/spreadsheet-engine";

/** Workbook order and relationship targets, independent of ZIP entry order. */
export function xlsxSheets(workbook: string | undefined, relationships: string | undefined, paths: Iterable<string>): { name: string; path: string; state?: string | undefined }[] {
  if (workbook && relationships) {
    const targets = new Map(parseXml(relationships).children.map(node => [
      node.attributes.find(attr => attr.localName === "Id")?.value,
      node.attributes.find(attr => attr.localName === "Target")?.value
    ]));
    return (parseXml(workbook).children.find(node => node.localName === "sheets")?.children ?? []).map(node => {
      const name = node.attributes.find(attr => attr.localName === "name")?.value ?? "";
      const target = targets.get(node.attributes.find(attr => attr.localName === "id")?.value);
      if (!target) throw new Error(`Missing worksheet relationship: ${name}`);
      return { name, path: resolvePath("/xl", target).slice(1), state: node.attributes.find(attr => attr.localName === "state")?.value };
    });
  }
  return Array.from(paths).filter(path => path.startsWith("xl/worksheets/") && path.endsWith(".xml")).map((path, index) => ({ name: `Sheet${index + 1}`, path }));
}

export function* xlsxHtmlIndex(names: readonly string[]): Generator<string> {
  yield "<h1>Overview</h1>\n<ul>\n";
  for (const [index, name] of names.entries()) yield `<li><a href="#sheet-${index + 1}">${escapeHtmlText(name)}</a></li>\n`;
  yield "</ul>\n";
}

export function* xlsxHtmlRows(rows: string[][], sheetPath: string, entries: ReadonlyMap<string, Uint8Array>): Generator<string> {
  const links = new Map<string, string>();
  const decoder = new TextDecoder();
  const slash = sheetPath.lastIndexOf("/");
  const relationships = entries.get(`${sheetPath.slice(0, slash)}/_rels/${sheetPath.slice(slash + 1)}.rels`);
  const targets = new Map<string, string>();
  if (relationships) for (const node of parseXml(decoder.decode(relationships)).children) {
    const attributes = Object.fromEntries(node.attributes.map(attr => [attr.localName, attr.value]));
    if (node.localName === "Relationship" && attributes.Type?.endsWith("/hyperlink") && attributes.Id && attributes.Target)
      targets.set(attributes.Id, attributes.Target);
  }
  const attribute = (node: XmlElement | undefined, name: string) => node?.attributes.find(attr => attr.localName === name)?.value;
  const styles = entries.get("xl/styles.xml");
  const root = styles ? parseXml(decoder.decode(styles)) : undefined;
  const fonts = root?.children.find(node => node.localName === "fonts")?.children.map(font => {
    const property = (name: string) => {
      const node = font.children.find(child => child.localName === name);
      return node ? attribute(node, "val") ?? (name === "u" ? "single" : "1") : undefined;
    };
    return xlsxHtmlFont(property("b"), attribute(font.children.find(node => node.localName === "color"), "rgb"), property("i"), property("u"), property("strike"));
  }) ?? [];
  const palette = root?.children.find(node => node.localName === "colors")?.children.find(node => node.localName === "indexedColors")
    ?.children.filter(node => node.localName === "rgbColor").slice(0, 64).map(node => attribute(node, "rgb")) ?? [];
  const fills = root?.children.find(node => node.localName === "fills")?.children.map(fill => {
    const pattern = fill.children.find(node => node.localName === "patternFill");
    const color = pattern?.children.find(node => node.localName === "fgColor");
    return xlsxHtmlFill(attribute(pattern, "patternType"), attribute(color, "rgb"), attribute(color, "indexed"), palette);
  }) ?? [];
  const parents = root?.children.find(node => node.localName === "cellStyleXfs")?.children ?? [];
  const visibleFills = root?.children.find(node => node.localName === "fills")?.children.map(fill =>
    fill.children.some(node => node.localName === "gradientFill" ||
      (node.localName === "patternFill" && ![undefined, "none"].includes(attribute(node, "patternType"))))) ?? [];
  const visibleBorders = root?.children.find(node => node.localName === "borders")?.children.map(border =>
    border.children.some(side => ![undefined, "none"].includes(attribute(side, "style")))) ?? [];
  const visibleStyles = root?.children.find(node => node.localName === "cellXfs")?.children.map(xf => {
    const parent = parents[Number(attribute(xf, "xfId") ?? 0)];
    return visibleFills[Number(attribute(xf, "fillId") ?? attribute(parent, "fillId") ?? 0)] ||
      visibleBorders[Number(attribute(xf, "borderId") ?? attribute(parent, "borderId") ?? 0)];
  }) ?? [];
  const cellFonts = root?.children.find(node => node.localName === "cellXfs")?.children.map(xf => {
    const parent = parents[Number(attribute(xf, "xfId") ?? 0)];
    return (fonts[Number(attribute(xf, "fontId") ?? attribute(parent, "fontId") ?? 0)] ?? 0n)
      | (fills[Number(attribute(xf, "fillId") ?? attribute(parent, "fillId") ?? 0)] ?? 0n);
  }) ?? [];
  const sheet = parseXml(decoder.decode(entries.get(sheetPath)));
  const fontByCell = new Map<string, bigint>();
  const hiddenRows = new Set<number>();
  const defaultHeight = Number(attribute(sheet.children.find(node => node.localName === "sheetFormatPr"), "defaultRowHeight"));
  const rowHeights = new Map<number, number>();
  let rowIndex = 0;
  let rowCount = 0;
  for (const row of (sheet.children.find(node => node.localName === "sheetData") ?? sheet).children) {
    if (row.localName !== "row") continue;
    const number = Number(attribute(row, "r"));
    if (Number.isSafeInteger(number) && number > 0 && number <= 1048576) rowIndex = Math.max(rowIndex, number - 1);
    const hidden = attribute(row, "hidden");
    if (hidden === "1" || hidden === "true") hiddenRows.add(rowIndex);
    const height = Number(attribute(row, "ht"));
    if (Number.isFinite(height) && height >= 0) rowHeights.set(rowIndex, height);
    let column = 0;
    for (const cell of row.children) {
      if (cell.localName !== "c") continue;
      let referencedColumn = 0;
      for (const ch of (attribute(cell, "r") ?? "").toUpperCase()) {
        if (ch < "A" || ch > "Z") break;
        referencedColumn = referencedColumn * 26 + ch.charCodeAt(0) - 64;
      }
      column = Math.max(column, referencedColumn - 1);
      // Empty formulas and visible blank cells occupy rows; font/number formats alone do not.
      const type = attribute(cell, "t");
      if ((rows[rowIndex]?.[column] ?? "") !== "" || visibleStyles[Number(attribute(cell, "s") ?? 0)] ||
        cell.children.some(node => node.localName === "f" ||
          (node.localName === "v" && node.text !== "" && !["s", "str", "inlineStr"].includes(type ?? ""))))
        rowCount = rowIndex + 1;
      fontByCell.set(formatA1(rowIndex, column++), cellFonts[Number(attribute(cell, "s") ?? 0)] ?? 0n);
    }
    rowIndex++;
  }
  if (sheet.children.some(node => node.localName === "drawing"))
    throw new Error("Unsupported worksheet drawing: HTML export would lose embedded charts or images");
  for (const node of sheet.children.find(child => child.localName === "hyperlinks")?.children ?? []) {
    if (node.localName !== "hyperlink") continue;
    const attributes = Object.fromEntries(node.attributes.map(attr => [attr.localName, attr.value]));
    const target = attributes.id ? targets.get(attributes.id) : "";
    if (target === undefined || !attributes.ref || (!target && !attributes.location)) continue;
    links.set(attributes.ref, target + (attributes.location ? `#${attributes.location}` : ""));
  }
  const merges = (sheet.children.find(node => node.localName === "mergeCells")?.children ?? [])
    .filter(node => node.localName === "mergeCell").map(node => xlsxHtmlMerge(attribute(node, "ref") ?? ""));
  for (const merge of merges) rowCount = Math.max(rowCount, merge.endRow + 1);
  for (let rowIndex = 0; rowIndex < rowCount; rowIndex++) {
    const row = rows[rowIndex] ?? [];
    const active = merges.filter(merge => merge.row <= rowIndex && merge.endRow >= rowIndex);
    let columns = row.length;
    for (const merge of active) columns = Math.max(columns, merge.column + 1);
    if (hiddenRows.has(rowIndex)) continue;
    const height = rowHeights.get(rowIndex) ?? defaultHeight;
    yield Number.isFinite(height) && height >= 0 ? `  <tr style="height:${height}pt">` : "  <tr>";
    for (let column = 0; column < columns; column++) {
      const merge = active.find(merge => column >= merge.column && column <= merge.endColumn);
      if (merge && (rowIndex !== merge.row || column !== merge.column)) continue;
      let spanRows = merge ? merge.endRow - merge.row + 1 : 1;
      if (merge) for (const hidden of hiddenRows) if (hidden >= merge.row && hidden <= merge.endRow) spanRows--;
      const value = row[column] ?? "";
      const href = links.get(formatA1(rowIndex, column)), text = escapeHtmlText(value);
      yield `${xlsxHtmlCell(fontByCell.get(formatA1(rowIndex, column)) ?? 0n, merge ? merge.endColumn - merge.column + 1 : 1, spanRows)}${href === undefined ? text : `<a href="${escapeHtmlText(href)}">${text}</a>`}</td>`;
    }
    yield "</tr>\n";
  }
}
