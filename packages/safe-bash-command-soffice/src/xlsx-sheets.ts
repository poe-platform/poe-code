import { parseXml } from "@poe-code/safe-fs/xml";
import { resolvePath } from "@poe-code/safe-fs/core";
import { escapeHtmlText } from "./html.js";
import { formatA1 } from "@poe-code/spreadsheet-engine";

/** Workbook order and relationship targets, independent of ZIP entry order. */
export function xlsxSheets(workbook: string | undefined, relationships: string | undefined, paths: Iterable<string>): { name: string; path: string }[] {
  if (workbook && relationships) {
    const targets = new Map(parseXml(relationships).children.map(node => [
      node.attributes.find(attr => attr.localName === "Id")?.value,
      node.attributes.find(attr => attr.localName === "Target")?.value
    ]));
    return (parseXml(workbook).children.find(node => node.localName === "sheets")?.children ?? []).map(node => {
      const name = node.attributes.find(attr => attr.localName === "name")?.value ?? "";
      const target = targets.get(node.attributes.find(attr => attr.localName === "id")?.value);
      if (!target) throw new Error(`Missing worksheet relationship: ${name}`);
      return { name, path: resolvePath("/xl", target).slice(1) };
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
  const sheet = parseXml(decoder.decode(entries.get(sheetPath)));
  if (sheet.children.some(node => node.localName === "drawing"))
    throw new Error("Unsupported worksheet drawing: HTML export would lose embedded charts or images");
  for (const node of sheet.children.find(child => child.localName === "hyperlinks")?.children ?? []) {
    if (node.localName !== "hyperlink") continue;
    const attributes = Object.fromEntries(node.attributes.map(attr => [attr.localName, attr.value]));
    const target = attributes.id ? targets.get(attributes.id) : "";
    if (target === undefined || !attributes.ref || (!target && !attributes.location)) continue;
    links.set(attributes.ref, target + (attributes.location ? `#${attributes.location}` : ""));
  }
  for (const [rowIndex, row] of rows.entries()) yield `  <tr>${row.map((value, column) => {
    const href = links.get(formatA1(rowIndex, column)), text = escapeHtmlText(value);
    return `<td>${href === undefined ? text : `<a href="${escapeHtmlText(href)}">${text}</a>`}</td>`;
  }).join("")}</tr>\n`;
}
