import type { XmlElement } from "@poe-code/safe-fs/xml";
import type { ImportedValue, Workbook } from "@poe-code/spreadsheet-ast";
import { escapeXlsx, metadataNode, type ElementWriter, type MetadataNode } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";

export const xlsxRichValueParts = ["rdRichValue", "rdRichValueStructure", "rdRichValueTypes"].map(kind => ({
  kind, relationship: "http://schemas.microsoft.com/office/2017/06/relationships/" + kind,
  name: "richData/" + kind + ".xml", contentType: "application/vnd.ms-excel." + kind.toLowerCase() + "+xml"
}));

/** Keep namespace declarations too: future metadata uses extension namespaces. */
export function readXlsxCellMetadata(node: XmlElement): ImportedValue {
  return { name: node.name, namespace: node.namespace,
    attributes: Object.fromEntries(node.attributes.map(attribute => [attribute.name, attribute.value])),
    text: node.text, children: node.children.map(readXlsxCellMetadata) };
}

export function writeXlsxCellMetadata(book: Workbook, xml: ElementWriter, charge: (amount?: number) => void) {
  const record = book.unsupportedRecords?.find(record => { charge(); return record.kind === "metadata"; });
  const root = metadataNode(record?.data, charge);
  if (!root || root.name.split(":").at(-1) !== "metadata" || root.namespace !== "http://schemas.openxmlformats.org/spreadsheetml/2006/main") return undefined;
  const parts = xlsxRichValueParts.flatMap(part => {
    const record = book.unsupportedRecords?.find(record => { charge(); return record.kind === part.kind; });
    const node = metadataNode(record?.data, charge);
    return node ? [{ ...part, record, content: writeMetadataXml(node, xml, charge) }] : [];
  });
  return { record, content: writeMetadataXml(root, xml, charge), parts };
}

function writeMetadataXml(root: MetadataNode, xml: ElementWriter, charge: (amount?: number) => void): string {
  const stack: { node: MetadataNode; expanded: boolean }[] = [{ node: root, expanded: false }];
  const rendered = new Map<MetadataNode, string>();
  while (stack.length) {
    charge();
    const item = stack.pop()!;
    if (!item.expanded) {
      stack.push({ ...item, expanded: true });
      for (let index = item.node.children.length - 1; index >= 0; index--)
        stack.push({ node: item.node.children[index]!, expanded: false });
      continue;
    }
    rendered.set(item.node, xml(item.node.name, item.node.attributes,
      escapeXlsx(item.node.text) + item.node.children.map(child => rendered.get(child)!).join("")));
    for (const child of item.node.children) rendered.delete(child);
  }
  return rendered.get(root)!;
}
