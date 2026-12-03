import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import type { ImportedValue, UnsupportedRecord } from "@poe-code/spreadsheet-ast";
import { SsconvertError, type CapabilityContext } from "@poe-code/spreadsheet-engine/contracts";
import { createXlsxXml, escapeXlsx, type ElementWriter } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";

const relationships = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const spreadsheet = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const compatibility = "http://schemas.openxmlformats.org/markup-compatibility/2006";
const excel = "urn:schemas-microsoft-com:office:excel";
const partTypes: Readonly<Record<string, { directory: string; extension: string; type: string }>> = {
  drawing: { directory: "drawings", extension: "xml", type: "application/vnd.openxmlformats-officedocument.drawing+xml" },
  vmlDrawing: { directory: "drawings", extension: "vml", type: "application/vnd.openxmlformats-officedocument.vmlDrawing" },
  ctrlProp: { directory: "ctrlProps", extension: "xml", type: "application/vnd.ms-excel.controlproperties+xml" }
};
type Relationship = { readonly id: string; readonly type: string; readonly target: string; readonly external: boolean };
export type ControlPart = { name: string; content: string; type: string; relation: string; id?: string };

function serialize(node: XmlElement, xml: ElementWriter, ids?: ReadonlyMap<string, string>, root = true): string {
  const attributes: Record<string, string> = root
    ? Object.fromEntries([...node.namespaces].filter(([prefix]) => prefix !== "xml").map(([prefix, uri]) => [prefix ? `xmlns:${prefix}` : "xmlns", uri])) : {};
  for (const attribute of node.attributes) {
    let value = attribute.value;
    if (ids && attribute.namespace === relationships) {
      const replacement = ids.get(value);
      if (!replacement) throw new SsconvertError("unsupported-feature", "Unsupported XLSX form control relationship");
      value = replacement;
    }
    attributes[attribute.name] = value;
  }
  return xml(node.name, attributes, node.content.map(item => item.kind === "element" ? serialize(item, xml, ids, false)
    : item.kind === "text" || item.kind === "cdata" ? escapeXlsx(item.text) : "").join(""));
}
function hasControls(node: XmlElement): boolean {
  return node.namespace === spreadsheet && node.localName === "controls"
    || node.namespace === compatibility && node.children.some(hasControls);
}

/** Retain the linked, self-contained form-control XML before schema recognition
 * discards markup-compatibility alternatives. No external target is opened. */
export async function readXlsxControls(source: XmlElement, relations: readonly Relationship[], opc: {
  document(name: string, mode?: "vml"): Promise<XmlElement>; relations(name: string): Promise<readonly Relationship[]>;
}, context: CapabilityContext): Promise<{ record: UnsupportedRecord; elements: readonly XmlElement[]; ids: ReadonlySet<string> } | undefined> {
  const controls = source.children.filter(hasControls);
  if (!controls.length) {
    for (const drawing of source.children.filter(node => node.namespace === spreadsheet && node.localName === "legacyDrawing")) {
      const id = drawing.attributes.find(attribute => attribute.namespace === relationships && attribute.localName === "id")?.value;
      const relation = relations.find(part => part.id === id);
      if (!relation || relation.external || relation.type !== `${relationships}/vmlDrawing`) continue;
      const pending = [await opc.document(relation.target, "vml")];
      while (pending.length) {
        context.signal.throwIfAborted();
        const node = pending.pop()!;
        if (node.namespace === excel && node.localName === "ClientData"
          && node.attributes.some(attribute => attribute.localName === "ObjectType" && attribute.value !== "Note")) {
          controls.push(drawing);
          break;
        }
        pending.push(...node.children);
      }
    }
    if (!controls.length) return undefined;
  }
  const elements = source.children.filter(node => controls.includes(node)
    || node.namespace === spreadsheet && ["drawing", "legacyDrawing"].includes(node.localName));
  const ids = new Set<string>();
  function references(node: XmlElement) {
    context.signal.throwIfAborted();
    for (const attribute of node.attributes) if (attribute.namespace === relationships) ids.add(attribute.value);
    for (const child of node.children) references(child);
  }
  elements.forEach(references);
  const xml = createXlsxXml({ ...context, limits: { ...context.limits, outputBytes: context.limits.inputBytes } }).element, parts: ImportedValue[] = [];
  for (const id of ids) {
    const relation = relations.find(part => part.id === id);
    const type = relation?.type.slice(relationships.length + 1);
    if (!relation || relation.external || relation.type !== `${relationships}/${type}` || !type || !Object.hasOwn(partTypes, type)
      || (await opc.relations(relation.target)).length) return undefined;
    parts.push({ id, relation: type, content: serialize(await opc.document(relation.target, type === "vmlDrawing" ? "vml" : undefined), xml) });
  }
  return { record: { source: "Gnumeric_Excel:xlsx", kind: "formControls", disposition: "retained",
    data: { elements: elements.map(node => serialize(node, xml)), parts } }, elements, ids };
}

export function writeXlsxControls(record: UnsupportedRecord | undefined, sheet: number, parts: ControlPart[],
  xml: ElementWriter, context: CapabilityContext, charge: (amount?: number) => void): string {
  if (!record) return "";
  const invalid = (): never => { throw new SsconvertError("invalid-request", "Invalid XLSX form control metadata"); };
  if (!record.data || typeof record.data !== "object" || Array.isArray(record.data)) return invalid();
  const data = record.data as Readonly<Record<string, ImportedValue>>;
  if (!Array.isArray(data.parts) || !Array.isArray(data.elements)) return invalid();
  let nodes = 0;
  const parse = (text: ImportedValue): XmlElement => {
    if (typeof text !== "string") return invalid();
    charge(text.length);
    return parseXml(text, { maxDepth: context.limits.xmlDepth ?? Infinity, maxNodes: (context.limits.workbookNodes ?? Infinity) - nodes,
      maxAttributes: context.limits.workbookNodes ?? Infinity, maxTextLength: context.limits.workbookTextBytes ?? context.limits.inputBytes,
      onElement() { nodes++; charge(); } });
  };
  const ids = new Map<string, string>();
  for (const [index, part] of data.parts.entries()) {
    charge();
    if (!part || typeof part !== "object" || Array.isArray(part) || typeof part.id !== "string" || ids.has(part.id)
      || typeof part.relation !== "string" || !Object.hasOwn(partTypes, part.relation)) return invalid();
    ids.set(part.id, `control${index + 1}`);
  }
  for (const [index, value] of data.parts.entries()) {
    const part = value as { id: string; relation: string; content: string }, type = partTypes[part.relation]!;
    let node = parse(part.content);
    if (part.relation === "vmlDrawing") {
      // Notes share the worksheet's single VML relationship with form controls.
      // Replace only note shapes with the writer's current (possibly edited) notes.
      const generatedIndex = parts.findIndex(part => part.relation === "vmlDrawing");
      const generated = generatedIndex < 0 ? undefined : parse(parts[generatedIndex]!.content);
      const content = node.content.filter(item => item.kind !== "element" || !item.children.some(child =>
        child.namespace === excel && child.localName === "ClientData" && child.attributes.some(a => a.localName === "ObjectType" && a.value === "Note")));
      if (generated) {
        for (const child of generated.children) {
          const id = child.attributes.find(attribute => attribute.name === "id")?.value;
          if (child.localName === "shapetype" && content.some(item => item.kind === "element" && item.namespace === child.namespace
            && item.localName === "shapetype" && item.attributes.some(attribute => attribute.name === "id" && attribute.value === id))) continue;
          content.push(parse(serialize(child, xml)));
        }
        parts.splice(generatedIndex, 1);
      }
      node = { ...node, content };
    }
    parts.push({ id: ids.get(part.id)!, name: `${type.directory}/control${sheet}_${index + 1}.${type.extension}`,
      relation: part.relation, type: type.type, content: serialize(node, xml, new Map()) });
  }
  return data.elements.map(element => serialize(parse(element), xml, ids)).join("");
}
