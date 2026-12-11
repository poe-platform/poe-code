import type { XmlElement } from "@poe-code/safe-fs/xml";
import type { ImportedValue, UnsupportedRecord, Workbook } from "@poe-code/spreadsheet-ast";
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

/** Resolve the one-based cell vm through metadata records to zero-based rich values. */
export function readXlsxRichErrors(records: readonly UnsupportedRecord[], charge: (amount?: number) => void): ReadonlyMap<string, string> {
  const parts = new Map<string, MetadataNode>();
  for (const record of records) {
    charge();
    if (!["metadata", "rdRichValue", "rdRichValueStructure"].includes(record.kind)) continue;
    const node = metadataNode(record.data, charge);
    if (node) parts.set(record.kind, node);
  }
  const metadata = parts.get("metadata");
  const nodes = new Map(metadata?.children.map(node => [node.name.split(":").at(-1), node]));
  const types = nodes.get("metadataTypes")?.children ?? [];
  const future = metadata?.children.find(node => node.name.split(":").at(-1) === "futureMetadata" && node.attributes.name === "XLRICHVALUE");
  const structures = parts.get("rdRichValueStructure")?.children.map(node => {
    charge(node.children.length + 1);
    return node.attributes.t === "_error" ? node.children.findIndex(key => key.attributes.n === "errorType" && key.attributes.t === "i") : -1;
  }) ?? [];
  // MS-XLSX rich-value errorType is the zero-based Excel ERROR.TYPE identity.
  const errors = ["#NULL!", "#DIV/0!", "#VALUE!", "#REF!", "#NAME?", "#NUM!", "#N/A",
    "#GETTING_DATA", "#SPILL!", "#CONNECT!", "#BLOCKED!", "#UNKNOWN!", "#FIELD!", "#CALC!"];
  const rich = parts.get("rdRichValue")?.children.map(node => {
    charge();
    const index = structures[Number(node.attributes.s)];
    const text = index === undefined ? undefined : node.children[index]?.text;
    return text?.trim() ? errors[Number(text)] : undefined;
  }) ?? [];
  const values = future?.children.map(block => {
    let error: string | undefined;
    for (const list of block.children) for (const extension of list.children) for (const value of extension.children) {
      charge();
      if (value.name.split(":").at(-1) === "rvb" && value.namespace === "http://schemas.microsoft.com/office/spreadsheetml/2017/richdata")
        error = rich[Number(value.attributes.i)];
    }
    return error;
  }) ?? [];
  const result = new Map<string, string>();
  for (const [index, block] of (nodes.get("valueMetadata")?.children ?? []).entries()) {
    charge();
    for (const record of block.children) {
      charge();
      if (types[Number(record.attributes.t) - 1]?.attributes.name !== "XLRICHVALUE") continue;
      const error = values[Number(record.attributes.v)];
      if (error) result.set(String(index + 1), error);
    }
  }
  return result;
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

export function writeMetadataXml(root: MetadataNode, xml: ElementWriter, charge: (amount?: number) => void): string {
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
