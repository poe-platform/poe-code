import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import type { ImportedValue, Sheet, UnsupportedRecord, Workbook } from "@poe-code/spreadsheet-ast";
import { SsconvertError, type CapabilityContext } from "@poe-code/spreadsheet-engine/contracts";
import { createXlsxXml, escapeXlsx, type ElementWriter } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";

const spreadsheet = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const relationships = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
type Relationship = { readonly id: string; readonly type: string; readonly target: string; readonly external: boolean };
type Package = { document(name: string): Promise<XmlElement>; relations(name: string): Promise<readonly Relationship[]> };
export type PivotPart = { name: string; content: string; type: string; relations: readonly { id: string; type: string; target: string }[] };
const attribute = (node: XmlElement, name: string, namespace = "") => node.attributes.find(a => a.localName === name && a.namespace === namespace)?.value;
function invalid(): never { throw new SsconvertError("invalid-request", "Invalid XLSX pivot metadata or relationship"); }

function serialize(node: XmlElement, xml: ElementWriter, format?: (id: string) => string, root = true): string {
  const attributes: Record<string, string> = root
    ? Object.fromEntries([...node.namespaces].filter(([prefix]) => prefix !== "xml").map(([prefix, uri]) => [prefix ? `xmlns:${prefix}` : "xmlns", uri])) : {};
  for (const a of node.attributes) attributes[a.name] = format && a.localName === "numFmtId" && !a.namespace ? format(a.value) : a.value;
  return xml(node.name, attributes, node.content.map(item => item.kind === "element" ? serialize(item, xml, format, false)
    : item.kind === "text" || item.kind === "cdata" ? escapeXlsx(item.text) : "").join(""));
}

/** Read the pivot parts without schema filtering: extension fields and refresh flags
 * belong to the saved pivot even when the converter does not evaluate them. */
export async function readXlsxPivots(source: XmlElement, relations: readonly Relationship[], opc: Package,
  styles: XmlElement | undefined, context: CapabilityContext): Promise<UnsupportedRecord[]> {
  const pivotRelations = relations.filter(r => r.type === relationships + "/pivotCacheDefinition" || r.type === relationships + "/pivotTable");
  if (!pivotRelations.length) return [];
  const xml = createXlsxXml({ ...context, limits: { ...context.limits, outputBytes: context.limits.inputBytes } }).element;
  const formats: Record<string, string> = {};
  for (const format of styles?.children.find(n => n.localName === "numFmts")?.children ?? []) {
    const id = attribute(format, "numFmtId"), code = attribute(format, "formatCode");
    if (id !== undefined && code !== undefined) formats[id] = code;
  }
  const result: UnsupportedRecord[] = [];
  for (const relation of pivotRelations) {
    const cache = relation.type === relationships + "/pivotCacheDefinition";
    if (relation.external) invalid();
    const node = await opc.document(relation.target), linked = await opc.relations(relation.target);
    const kind = cache ? "pivotCacheDefinition" : "pivotTableDefinition";
    if (node.namespace !== spreadsheet || node.localName !== kind) invalid();
    const data: Record<string, ImportedValue> = { xml: serialize(node, xml), formats };
    if (cache) {
      const reference = source.children.find(n => n.localName === "pivotCaches")?.children.find(n => attribute(n, "id", relationships) === relation.id);
      const cacheId = reference && attribute(reference, "cacheId");
      if (cacheId === undefined) invalid();
      data.cacheId = cacheId;
      const recordsId = attribute(node, "id", relationships);
      if (recordsId !== undefined) {
        const records = linked.find(r => r.id === recordsId && r.type === relationships + "/pivotCacheRecords" && !r.external);
        if (!records || (await opc.relations(records.target)).length) invalid();
        const document = await opc.document(records.target);
        if (document.namespace !== spreadsheet || document.localName !== "pivotCacheRecords") invalid();
        data.records = serialize(document, xml);
      }
      if (linked.some(r => r.id !== recordsId || r.type !== relationships + "/pivotCacheRecords" || r.external)) invalid();
    } else {
      if (linked.some(r => r.type !== relationships + "/pivotCacheDefinition" || r.external) || linked.length > 1) invalid();
      if (linked[0]) data.cacheRelationId = linked[0].id;
    }
    result.push({ source: relation.target, kind, disposition: "retained", data });
  }
  return result;
}

export function createXlsxPivots(book: Workbook, xml: ElementWriter, context: CapabilityContext,
  charge: (amount?: number) => void, numberFormat: (code: string) => number) {
  const handled = new Set<UnsupportedRecord>(), caches = new Map<string, string>();
  const parts: PivotPart[] = [], references: { cacheId: string; name: string }[] = [];
  let nodes = 0;
  const parse = (text: ImportedValue | undefined, name: string): XmlElement => {
    if (typeof text !== "string") return invalid();
    charge(text.length);
    const node = parseXml(text, { maxDepth: context.limits.xmlDepth ?? Infinity, maxNodes: (context.limits.workbookNodes ?? Infinity) - nodes,
      maxAttributes: context.limits.workbookNodes ?? Infinity, maxTextLength: context.limits.workbookTextBytes ?? context.limits.inputBytes,
      onElement() { nodes++; charge(); } });
    if (node.namespace !== spreadsheet || node.localName !== name) invalid();
    return node;
  };
  const read = (record: UnsupportedRecord) => {
    if (!record.data || typeof record.data !== "object" || Array.isArray(record.data)) return invalid();
    const data = record.data as Readonly<Record<string, ImportedValue>>;
    const node = parse(data.xml, record.kind);
    const formats = data.formats;
    if (!formats || typeof formats !== "object" || Array.isArray(formats)) return invalid();
    const content = serialize(node, xml, id => {
      const code = Object.hasOwn(formats, id) ? (formats as Readonly<Record<string, ImportedValue>>)[id] : undefined;
      if (code !== undefined && typeof code !== "string") return invalid();
      return code === undefined ? id : String(numberFormat(code));
    });
    handled.add(record);
    return { data, node, content };
  };
  for (const record of book.unsupportedRecords ?? []) {
    if (record.kind !== "pivotCacheDefinition") continue;
    const { data, node, content } = read(record);
    if (typeof data.cacheId !== "string" || caches.has(data.cacheId)) invalid();
    const index = caches.size + 1, name = `pivotCache/pivotCacheDefinition${index}.xml`;
    caches.set(data.cacheId, name); references.push({ cacheId: data.cacheId, name });
    const relations: PivotPart["relations"][number][] = [];
    const id = attribute(node, "id", relationships);
    if (id !== undefined) {
      const records = parse(data.records, "pivotCacheRecords"), target = `pivotCacheRecords${index}.xml`;
      parts.push({ name: "pivotCache/" + target, content: serialize(records, xml), type: "pivotCacheRecords", relations: [] });
      relations.push({ id, type: relationships + "/pivotCacheRecords", target });
    }
    parts.push({ name, content, type: "pivotCacheDefinition", relations });
  }
  return { handled, parts, references, sheet(sheet: Sheet, index: number) {
    const parts: PivotPart[] = [], references: { id: string; name: string }[] = [];
    for (const record of sheet.unsupportedRecords ?? []) {
      if (record.kind !== "pivotTableDefinition") continue;
      const { data, node, content } = read(record), cache = caches.get(attribute(node, "cacheId") ?? "");
      if (!cache) invalid();
      const id = data.cacheRelationId ?? "rId1";
      if (typeof id !== "string") invalid();
      const name = `pivotTables/pivotTable${index}_${parts.length + 1}.xml`;
      references.push({ id: `pivot${parts.length + 1}`, name });
      parts.push({ name, content, type: "pivotTable", relations: [{ id, type: relationships + "/pivotCacheDefinition", target: "../" + cache }] });
    }
    return { parts, references };
  } };
}
