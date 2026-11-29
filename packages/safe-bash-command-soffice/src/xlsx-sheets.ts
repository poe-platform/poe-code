import { parseXml } from "@poe-code/safe-fs/xml";
import { resolvePath } from "@poe-code/safe-fs/core";
import { escapeHtmlText } from "./html.js";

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
