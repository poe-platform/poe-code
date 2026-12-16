import { parseXmlSteps, type XmlElement } from "@poe-code/safe-fs/xml";
import type { MetadataTag } from "./png.js";
import type { Resources } from "./resources.js";

function normalizeXmpDate(raw: string): string {
  const value = raw.trim();
  const date = value.slice(0, 10).split("-");
  if ((date.length !== 2 && date.length !== 3) || date[0]!.length !== 4 || date[1]!.length !== 2 || (date.length === 3 && date[2]!.length !== 2)
    || date.some(part => [...part].some(char => char < "0" || char > "9"))
    || (value.length > 10 && value[10] !== "T") || Number.isNaN(Date.parse(value))) return raw;
  return date.join(":") + (value.length > 10 ? ` ${value.slice(11)}` : "");
}

export function inspectXmp(xmlStreams: readonly string[], resources: Resources): MetadataTag[] {
  // Only top-level RDF properties belong to the document; history entries do not.
  const rdf = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";
  const xmp: MetadataTag[] = [];
  const properties = new Map([
    ["http://ns.adobe.com/pdf/1.3/", new Map([["PDFVersion", "PDFVersion"], ["Keywords", "Keywords"], ["Producer", "Producer"]])],
    ["http://ns.adobe.com/xap/1.0/", new Map([["CreatorTool", "CreatorTool"], ["CreateDate", "CreateDate"], ["ModifyDate", "ModifyDate"]])],
    ["http://purl.org/dc/elements/1.1/", new Map([["title", "Title"], ["creator", "Creator"], ["description", "Description"]])],
  ]);
  const admitProperty = (namespace: string, name: string, value: string, listValues?: readonly string[]): void => {
    const tag = properties.get(namespace)?.get(name);
    if (tag && !xmp.some(item => item.name === tag) && value) {
      const group = namespace === "http://ns.adobe.com/pdf/1.3/" ? "XMP-pdf"
        : namespace === "http://ns.adobe.com/xap/1.0/" ? "XMP-xmp" : "XMP-dc";
      resources.admit("decoded", value.length * 2);
      resources.admit("retained", value.length * 8 + 256);
      const display = tag === "CreateDate" || tag === "ModifyDate" ? normalizeXmpDate(value) : value;
      xmp.push({ name: tag, rawName: tag, value: display, raw: new TextEncoder().encode(display), chunkType: "iTXt", index: xmp.length, instance: 0, offset: 0, group, ...(listValues && listValues.length > 1 ? { listValues } : {}) });
    }
  };
  for (const xml of xmlStreams) {
    resources.admit("retained", xml.length * 8);
    let root: XmlElement;
    try {
      const parser = parseXmlSteps(xml, { onElement() { resources.admit("retained", 256); } });
      let step = parser.next();
      while (!step.done) {
        resources.admit("work", step.value);
        step = parser.next();
      }
      root = step.value;
    } catch (error) {
      // Other PDF streams need not be XML, and malformed XMP is not metadata.
      if (error instanceof SyntaxError) continue;
      throw error;
    }
    const graphs = root.namespace === rdf && root.localName === "RDF" ? [root]
      : root.namespace === "adobe:ns:meta/" && root.localName === "xmpmeta"
        ? root.children.filter(child => child.namespace === rdf && child.localName === "RDF") : [];
    for (const graph of graphs) {
      for (const description of graph.children) {
        if (description.namespace !== rdf || description.localName !== "Description") continue;
        for (const attribute of description.attributes) admitProperty(attribute.namespace, attribute.localName, attribute.value);
        for (const property of description.children) {
          if (!property.children.length) {
            admitProperty(property.namespace, property.localName, property.text);
          } else {
            const container = property.children[0]!;
            if (container.namespace !== rdf || !["Alt", "Seq", "Bag"].includes(container.localName)) continue;
            if (property.namespace === "http://purl.org/dc/elements/1.1/" && property.localName === "creator" && container.localName === "Seq") {
              const values = container.children.filter(child => child.namespace === rdf && child.localName === "li" && !child.children.length).map(child => child.text);
              admitProperty(property.namespace, property.localName, values.join(", "), values);
              continue;
            }
            const item = container.children.find(child => child.namespace === rdf && child.localName === "li");
            if (item && !item.children.length) admitProperty(property.namespace, property.localName, item.text);
          }
        }
      }
    }
  }

  return xmp;
}
