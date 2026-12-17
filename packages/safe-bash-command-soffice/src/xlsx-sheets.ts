import { xlsxHtmlColumns, xlsxHtmlDigitWidth } from "./xlsx-html-columns.js";
import { xlsxHtmlMerge, xlsxHtmlMergeRows } from "./xlsx-html-merges.js";
import { xlsxHtmlFont, xlsxHtmlFontColor, xlsxHtmlCell, xlsxHtmlFill, xlsxHtmlAlignment, xlsxHtmlBorder } from "./xlsx-html-font.js";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { resolvePath } from "@poe-code/safe-fs/core";
import { escapeHtmlText } from "./html-escape.js";
import { themeColors } from "@poe-code/spreadsheet-format-xlsx/xlsx-styles";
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

export function* xlsxHtmlRows(rows: string[][], sheetPath: string, entries: ReadonlyMap<string, Uint8Array>, signal: AbortSignal, rightAlignedCells: ReadonlySet<string>): Generator<string> {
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
  const palette = root?.children.find(node => node.localName === "colors")?.children.find(node => node.localName === "indexedColors")
    ?.children.filter(node => node.localName === "rgbColor").slice(0, 64).map(node => attribute(node, "rgb")) ?? [];
  const theme = entries.get("xl/theme/theme1.xml");
  const colors = themeColors(theme ? parseXml(decoder.decode(theme)) : undefined);
  const fonts = root?.children.find(node => node.localName === "fonts")?.children.map(font => {
    const property = (name: string) => {
      const node = font.children.find(child => child.localName === name);
      return node ? attribute(node, "val") ?? (name === "u" ? "single" : "1") : undefined;
    };
    const color = font.children.find(node => node.localName === "color");
    const rgb = xlsxHtmlFontColor(attribute(color, "rgb"), attribute(color, "indexed"), attribute(color, "theme"), attribute(color, "tint"), colors, palette);
    return xlsxHtmlFont(property("b"), rgb, property("i"), property("u"), property("strike"), attribute(font.children.find(node => node.localName === "sz"), "val"));
  }) ?? [];
  const fills = root?.children.find(node => node.localName === "fills")?.children.map(fill => {
    const pattern = fill.children.find(node => node.localName === "patternFill");
    const color = pattern?.children.find(node => node.localName === "fgColor");
    return xlsxHtmlFill(attribute(pattern, "patternType"), attribute(color, "rgb"), attribute(color, "indexed"), palette);
  }) ?? [];
  const parents = root?.children.find(node => node.localName === "cellStyleXfs")?.children ?? [];
  const normal = root?.children.find(node => node.localName === "cellStyles")?.children
    .find(node => attribute(node, "builtinId") === "0");
  const normalFontId = Number(attribute(parents[Number(attribute(normal, "xfId") ?? 0)], "fontId") ?? 0);
  const normalFont = root?.children.find(node => node.localName === "fonts")?.children[normalFontId];
  const normalProperty = (name: string) => {
    const node = normalFont?.children.find(child => child.localName === name);
    return node ? attribute(node, "val") ?? "1" : undefined;
  };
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
  const borders = root?.children.find(node => node.localName === "borders")?.children ?? [];
  const cellBorders: string[] = [];
  const cellFamilies: (string | undefined)[] = [];
  const cellFonts = root?.children.find(node => node.localName === "cellXfs")?.children.map(xf => {
    const parent = parents[Number(attribute(xf, "xfId") ?? 0)];
    const fontId = Number(attribute(xf, "fontId") ?? attribute(parent, "fontId") ?? 0);
    cellFamilies.push(attribute(root?.children.find(node => node.localName === "fonts")?.children[fontId]?.children.find(node => node.localName === "name"), "val"));
    const alignment = xf.children.find(node => node.localName === "alignment") ?? parent?.children.find(node => node.localName === "alignment");
    const border = borders[Number(attribute(xf, "borderId") ?? attribute(parent, "borderId") ?? 0)];
    cellBorders.push((["top", "bottom", "left", "right"] as const).flatMap(side => {
      const edge = border?.children.find(node => node.localName === side);
      const color = edge?.children.find(node => node.localName === "color");
      const css = xlsxHtmlBorder(side, attribute(edge, "style"), attribute(color, "rgb"), attribute(color, "indexed"), attribute(color, "theme"), attribute(color, "tint"), colors, palette);
      return css ? [css] : [];
    }).join(";"));
    return xlsxHtmlAlignment(attribute(alignment, "horizontal")) | (fonts[fontId] ?? 0n)
      | (fills[Number(attribute(xf, "fillId") ?? attribute(parent, "fillId") ?? 0)] ?? 0n);
  }) ?? [];
  const sheet = parseXml(decoder.decode(entries.get(sheetPath)));
  const familyByCell = new Map<string, string | undefined>();
  const borderByCell = new Map<string, string | undefined>();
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
      borderByCell.set(formatA1(rowIndex, column), cellBorders[Number(attribute(cell, "s") ?? 0)]);
      familyByCell.set(formatA1(rowIndex, column), cellFamilies[Number(attribute(cell, "s") ?? 0)]);
      const rightAligned = rightAlignedCells.has(`${rowIndex}:${column}`);
      fontByCell.set(formatA1(rowIndex, column++), (cellFonts[Number(attribute(cell, "s") ?? 0)] ?? 0n) | (rightAligned ? 1n << 57n : 0n));
    }
    rowIndex++;
  }
  if (sheet.children.some(node => node.localName === "drawing"))
    throw new Error("Unsupported worksheet drawing: HTML export would lose embedded charts or images");
  for (const drawing of sheet.children.filter(node => node.localName === "legacyDrawing")) {
    const relation = relationships && parseXml(decoder.decode(relationships)).children.find(node =>
      attribute(node, "Id") === attribute(drawing, "id") && attribute(node, "TargetMode") !== "External"
      && attribute(node, "Type") === "http://schemas.openxmlformats.org/officeDocument/2006/relationships/vmlDrawing");
    const target = relation && attribute(relation, "Target");
    const content = target && entries.get(resolvePath(`/${sheetPath.slice(0, slash)}`, target).slice(1));
    if (!content) continue;
    const pending = [parseXml(decoder.decode(content))];
    while (pending.length) {
      signal.throwIfAborted();
      const node = pending.pop()!;
      if (node.namespace === "urn:schemas-microsoft-com:office:excel" && node.localName === "ClientData"
        && node.attributes.some(attribute => attribute.localName === "ObjectType" && attribute.value !== "Note"))
        throw new Error("Unsupported XLSX legacy form control: HTML export would lose the control or caption");
      pending.push(...node.children);
    }
  }
  for (const node of sheet.children.find(child => child.localName === "hyperlinks")?.children ?? []) {
    if (node.localName !== "hyperlink") continue;
    const attributes = Object.fromEntries(node.attributes.map(attr => [attr.localName, attr.value]));
    const target = attributes.id ? targets.get(attributes.id) : "";
    if (target === undefined || !attributes.ref || (!target && !attributes.location)) continue;
    links.set(attributes.ref, target + (attributes.location ? `#${attributes.location}` : ""));
  }
  const ranges = (sheet.children.find(node => node.localName === "mergeCells")?.children ?? [])
    .filter(node => node.localName === "mergeCell").map(node => {
      signal.throwIfAborted(); return xlsxHtmlMerge(attribute(node, "ref") ?? "");
    });
  const merges = xlsxHtmlMergeRows(ranges, [...hiddenRows].sort((a, b) => a - b), signal);
  let columnCount = 0;
  for (const row of rows) columnCount = Math.max(columnCount, row.length);
  for (const range of ranges) columnCount = Math.max(columnCount, range.endColumn + 1);
  yield* xlsxHtmlColumns({
    digitWidth: xlsxHtmlDigitWidth(normalProperty("name"), normalProperty("sz"), normalProperty("b"), normalProperty("i")),
    defaultWidth: Number(attribute(sheet.children.find(node => node.localName === "sheetFormatPr"), "defaultColWidth")),
    ranges: (sheet.children.find(node => node.localName === "cols")?.children ?? []).filter(node => node.localName === "col")
      .map(node => ({ min: Number(attribute(node, "min")), max: Number(attribute(node, "max")), width: Number(attribute(node, "width")) }))
  }, columnCount, signal);
  for (let rowIndex = 0; rowIndex < Math.max(rowCount, merges.rows); rowIndex++) {
    signal.throwIfAborted();
    if (hiddenRows.has(rowIndex)) continue;
    const row = rows[rowIndex] ?? [], spans = merges.at(rowIndex);
    const columns = Math.max(row.length, (spans.at(-1)?.endColumn ?? -1) + 1);
    let spanIndex = 0;
    const height = rowHeights.get(rowIndex) ?? defaultHeight;
    yield Number.isFinite(height) && height >= 0 ? `  <tr style="height:${height}pt">` : "  <tr>";
    for (let column = 0; column < columns; column++) {
      signal.throwIfAborted();
      while (spans[spanIndex] && spans[spanIndex]!.endColumn < column) spanIndex++;
      const span = spans[spanIndex]?.startColumn === column ? spans[spanIndex] : undefined;
      const address = formatA1(rowIndex, column);
      const covered = span && span.startRow !== rowIndex;
      if (!span || span.row === rowIndex) {
        const href = covered ? undefined : links.get(address), text = covered ? "" : escapeHtmlText(row[column] ?? "");
        yield `${xlsxHtmlCell(covered ? 0n : fontByCell.get(address) ?? 0n, span ? span.endColumn - column + 1 : 1, span?.rowspan, covered ? undefined : familyByCell.get(address), covered ? undefined : borderByCell.get(address))}${href === undefined ? text : `<a href="${escapeHtmlText(href)}">${text}</a>`}</td>`;
      }
      if (span) column = span.endColumn;
    }
    yield "</tr>\n";
  }
}
