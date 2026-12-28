import { exifTags, gpsTags, iptcTags, xmpTags } from "./jpeg-tags.js";
import { parseXmlSteps, type XmlElement, type XmlContent } from "@poe-code/safe-fs/xml";
import type { MetadataTag, TagAssignment } from "./png.js";
import { Resources, type EngineOptions } from "./resources.js";
import { matchesTag } from "./selectors.js";

const contactFields: Readonly<Record<string, string>> = { CreatorCity: "CiAdrCity", CreatorCountry: "CiAdrCtry" };

/** Restore the admitted contact structure while retaining explicitly selected flat fields. */
export function structureXmpTags(tags: readonly MetadataTag[], names: readonly string[], resources: Resources): readonly MetadataTag[] {
  resources.admit("work", tags.length * 64 + names.reduce((sum, name) => sum + name.length + 1, 0) * tags.length);
  resources.admit("retained", tags.length * 16 + names.reduce((sum, name) => sum + name.length + 1, 0) * 8 + 1024);
  const result: MetadataTag[] = [];
  const fields: Record<string, string> = {};
  let contact: MetadataTag | undefined;
  for (const tag of tags) {
    const field = tag.group === "XMP-iptcCore" ? contactFields[tag.name] : undefined;
    if (!field) { result.push(tag); continue; }
    resources.admit("work", tag.value.length + 64);
    resources.admit("retained", tag.value.length * 2 + 128);
    fields[field] = tag.value;
    if (!contact) {
      contact = { ...tag, name: "CreatorContactInfo", rawName: "CreatorContactInfo", value: "", raw: new Uint8Array(), structValue: fields };
      result.push(contact);
    }
    if (names.some(name => !name.includes("*") && !name.includes("?") && name.split(":").at(-1)?.toLowerCase() !== "all" && matchesTag(name, tag, resources))) result.push(tag);
  }
  return result;
}

const rdf = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";
const dc = "http://purl.org/dc/elements/1.1/";
const xmp = "http://ns.adobe.com/xap/1.0/";
const pdf = "http://ns.adobe.com/pdf/1.3/";
const iptcCore = "http://iptc.org/std/Iptc4xmpCore/1.0/xmlns/";
export const xmpWriteTags: Readonly<Record<string, readonly [string, string, string?]>> = {
  Title: [dc, "title", "Alt"], Description: [dc, "description", "Alt"],
  Creator: [dc, "creator", "Seq"], Subject: [dc, "subject", "Bag"],
  Copyright: [dc, "rights", "Alt"], CreatorTool: [xmp, "CreatorTool"],
  CreateDate: [xmp, "CreateDate"], ModifyDate: [xmp, "ModifyDate"],
  Keywords: [pdf, "Keywords"], Producer: [pdf, "Producer"], Author: [pdf, "Author"],
};

// Nonstandard Adobe aliases are updated only when already present.
const xmpWriteAliases: Readonly<Record<string, readonly (readonly [string, string, string?])[]>> = {
  Title: [[pdf, "Title"], [xmp, "Title", "Alt"]], Author: [[xmp, "Author"]],
};

function parse(input: Uint8Array, resources: Resources) {
  resources.admit("input", input.length);
  resources.admit("decoded", input.length * 2);
  resources.admit("retained", input.length * 16);
  const parser = parseXmlSteps(new TextDecoder("utf-8", { fatal: true }).decode(input), {
    onElement() { resources.admit("retained", 256); },
  });
  let step = parser.next();
  while (!step.done) { resources.admit("work", step.value); step = parser.next(); }
  const root = step.value;
  const graphs = root.namespace === rdf && root.localName === "RDF" ? [root]
    : root.namespace === "adobe:ns:meta/" && root.localName === "xmpmeta"
      ? root.children.filter(child => child.namespace === rdf && child.localName === "RDF") : [];
  if (!graphs.length) throw new Error("Invalid XMP RDF document");
  const descriptions = graphs.flatMap(graph => graph.children.filter(child => child.namespace === rdf && child.localName === "Description"));
  return { root, descriptions };
}

function normalizeXmpDate(raw: string): string {
  const value = raw.trim();
  const date = value.slice(0, 10).split("-");
  if ((date.length !== 2 && date.length !== 3) || date[0]!.length !== 4 || date[1]!.length !== 2 || (date.length === 3 && date[2]!.length !== 2)
    || date.some(part => [...part].some(char => char < "0" || char > "9"))
    || (value.length > 10 && value[10] !== "T") || Number.isNaN(Date.parse(value))) return raw;
  return date.join(":") + (value.length > 10 ? ` ${value.slice(11)}` : "");
}

function readXmp(root: XmlElement, resources: Resources): MetadataTag[] {
  const xmp: MetadataTag[] = [];
  if (root.namespace === "adobe:ns:meta/" && root.localName === "xmpmeta") {
    for (const attribute of root.attributes) {
      resources.admit("work", 1);
      if (attribute.namespace !== root.namespace || attribute.localName !== "xmptk") continue;
      resources.admit("decoded", attribute.value.length * 2);
      resources.admit("retained", attribute.value.length * 8 + 256);
      xmp.push({ name: "XMPToolkit", rawName: "XMPToolkit", value: attribute.value, raw: new TextEncoder().encode(attribute.value), chunkType: "iTXt", index: xmp.length, instance: 0, offset: 0, group: "XMP-x" });
    }
  }
  const properties = new Map([
    ["http://ns.adobe.com/pdf/1.3/", new Map([["PDFVersion", "PDFVersion"], ["Keywords", "Keywords"], ["Producer", "Producer"], ["Author", "Author"]])],
    ["http://ns.adobe.com/xap/1.0/", new Map([["CreatorTool", "CreatorTool"], ["CreateDate", "CreateDate"], ["ModifyDate", "ModifyDate"], ["MetadataDate", "MetadataDate"], ["Rating", "Rating"], ["Label", "Label"]])],
    ["http://purl.org/dc/elements/1.1/", new Map(Object.entries(xmpTags))],
    ["http://ns.adobe.com/photoshop/1.0/", new Map([...Object.values(iptcTags), "AuthorsPosition", "CaptionWriter", "Instructions"].map(name => [name, name]))],
    ["http://ns.adobe.com/xap/1.0/rights/", new Map(["Marked", "WebStatement", "UsageTerms"].map(name => [name, name]))],
    ["http://ns.adobe.com/tiff/1.0/", new Map(Object.values(exifTags).map(name => [name, name]))],
    ["http://ns.adobe.com/exif/1.0/", new Map([...Object.values(exifTags), ...Object.values(gpsTags), "DateTime"].map(name => [name, name]))],
    [iptcCore, new Map(Object.entries(contactFields).map(([tag, field]) => ["CreatorContactInfo." + field, tag]))],
  ]);
  const groups: Readonly<Record<string, string>> = {
    "http://ns.adobe.com/pdf/1.3/": "XMP-pdf", "http://ns.adobe.com/xap/1.0/": "XMP-xmp",
    "http://purl.org/dc/elements/1.1/": "XMP-dc", "http://ns.adobe.com/photoshop/1.0/": "XMP-photoshop",
    "http://ns.adobe.com/xap/1.0/rights/": "XMP-xmpRights", "http://ns.adobe.com/tiff/1.0/": "XMP-tiff",
    "http://ns.adobe.com/exif/1.0/": "XMP-exif",
    [iptcCore]: "XMP-iptcCore",
  };
  const admitProperty = (namespace: string, name: string, value: string, listValues?: readonly string[], language?: string): void => {
    const baseTag = properties.get(namespace)?.get(name);
    const suffix = language && language !== "x-default" ? "-" + language : "";
    const tag = baseTag && baseTag + suffix;
    if (tag && !xmp.some(item => item.name === tag) && value) {
      const group = groups[namespace]!;
      resources.admit("decoded", value.length * 2);
      resources.admit("retained", value.length * 8 + 256);
      const display = tag === "CreateDate" || tag === "ModifyDate" || tag === "MetadataDate" || tag === "DateTime" ? normalizeXmpDate(value) : value;
      xmp.push({ name: tag, rawName: tag, value: display, raw: new TextEncoder().encode(display), chunkType: "iTXt", index: xmp.length, instance: 0, offset: 0, group, ...(listValues && listValues.length > 1 ? { listValues } : {}) });
      if (namespace === dc && name === "rights") xmp.push({ ...xmp[xmp.length - 1]!, name: "Copyright" + suffix, rawName: "Copyright" + suffix, index: xmp.length });
    }
  };
    const graphs = root.namespace === rdf && root.localName === "RDF" ? [root]
      : root.namespace === "adobe:ns:meta/" && root.localName === "xmpmeta"
        ? root.children.filter(child => child.namespace === rdf && child.localName === "RDF") : [];
    for (const graph of graphs) {
      for (const description of graph.children) {
        if (description.namespace !== rdf || description.localName !== "Description") continue;
        for (const attribute of description.attributes) admitProperty(attribute.namespace, attribute.localName, attribute.value);
        for (const property of description.children) {
          if (property.namespace === iptcCore && property.localName === "CreatorContactInfo") {
            const nested = property.children[0];
            const contact = nested?.namespace === rdf && nested.localName === "Description" ? nested : property;
            for (const attribute of contact.attributes) {
              resources.admit("work", 1);
              if (attribute.namespace === iptcCore) admitProperty(iptcCore, "CreatorContactInfo." + attribute.localName, attribute.value);
            }
            for (const field of contact.children) {
              resources.admit("work", 1);
              if (field.namespace === iptcCore && !field.children.length) admitProperty(iptcCore, "CreatorContactInfo." + field.localName, field.text);
            }
            continue;
          }
          if (!property.children.length) {
            admitProperty(property.namespace, property.localName, property.text);
          } else {
            const container = property.children[0]!;
            if (container.namespace !== rdf || !["Alt", "Seq", "Bag"].includes(container.localName)) continue;
            if (container.localName === "Seq" || container.localName === "Bag") {
              const values = container.children.filter(child => child.namespace === rdf && child.localName === "li" && !child.children.length).map(child => child.text);
              admitProperty(property.namespace, property.localName, values.join(", "), values);
              continue;
            }
            for (const item of container.children) {
              if (item.namespace !== rdf || item.localName !== "li" || item.children.length) continue;
              const language = item.attributes.find(attribute => attribute.namespace === "http://www.w3.org/XML/1998/namespace" && attribute.localName === "lang")?.value;
              admitProperty(property.namespace, property.localName, item.text, undefined, language);
            }
          }
        }
      }
    }
  return xmp;
}
export function inspectXmp(xmlStreams: readonly string[], resources: Resources): MetadataTag[] {
  const xmp: MetadataTag[] = [];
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
    for (const tag of readXmp(root, resources)) if (!xmp.some(existing => existing.name === tag.name)) xmp.push(tag);
  }

  return xmp;
}

/** Search bytes without decoding the whole file or retaining incomplete packets. */
export function scanXmp(input: Uint8Array, tags: readonly MetadataTag[], resources: Resources): readonly MetadataTag[] {
  resources.admit("work", tags.length);
  if (tags.some(tag => tag.group.startsWith("XMP"))) return tags;
  let start = -1, ending = false;
  const matches = (offset: number, text: string): boolean => {
    resources.admit("work", Math.min(text.length, input.length - offset));
    for (let i = 0; i < text.length; i++) if (input[offset + i] !== text.charCodeAt(i)) return false;
    return true;
  };
  // Each bounded block is admitted before examining it, including empty searches.
  for (let block = 0; block < input.length; block += 4096) {
    const end = Math.min(block + 4096, input.length);
    resources.admit("work", end - block);
    for (let position = block; position < end; position++) {
      if (input[position] === 60) {
        if (matches(position, "<?xpacket begin=")) { start = position; ending = false; }
        else if (start >= 0 && matches(position, "<?xpacket end=")) ending = true;
      }
      if (!ending || input[position] !== 63 || !matches(position, "?>")) continue;
      const length = position + 2 - start;
      resources.admit("decoded", length * 2);
      resources.admit("retained", length * 6);
      const xml = new TextDecoder().decode(input.subarray(start, position + 2));
      const found = inspectXmp([xml], resources);
      if (found.length) {
        resources.admit("retained", (tags.length + found.length) * 8);
        return [...tags, ...found];
      }
      start = -1; ending = false;
    }
  }
  return tags;
}

export function inspectXmpFile(input: Uint8Array, options: EngineOptions | Resources): { readonly tags: readonly MetadataTag[] } {
  const resources = options instanceof Resources ? options : new Resources(options);
  const { root } = parse(input, resources);
  const tags = readXmp(root, resources);
  for (const [name, value] of [["FileType", "XMP"], ["MIMEType", "application/rdf+xml"]] as const) {
    resources.admit("retained", value.length * 8 + 256);
    tags.unshift({ name, rawName: name, value, group: "File", chunkType: "XMP", index: 0, instance: 0, offset: 0, raw: new TextEncoder().encode(value) });
  }
  return { tags };
}

export function editXmp(input: Uint8Array, assignments: readonly TagAssignment[], options: EngineOptions | Resources): Uint8Array {
  const resources = options instanceof Resources ? options : new Resources(options);
  const { root, descriptions } = parse(input, resources);
  if (!descriptions.length) throw new Error("XMP has no writable RDF description");
  const changes = new Map<string, string[]>();
  const escape = (value: string): string => {
    resources.admit("work", value.length * 8);
    resources.admit("retained", value.length * 24);
    return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("\r", "&#13;").replaceAll("\n", "&#10;").replaceAll("\t", "&#9;");
  };
  for (const assignment of assignments) {
    resources.admit("work", assignment.name.length * 32 + assignment.value.length);
    const name = Object.keys(xmpWriteTags).find(name => name.toLowerCase() === assignment.name.toLowerCase());
    if (!name || assignment.operation !== "set") throw new Error("Tag write not yet supported: " + assignment.name);
    resources.admit("retained", 64);
    const list = ["Seq", "Bag"].includes(xmpWriteTags[name]?.[2] ?? "");
    if (list && assignment.value && changes.has(name)) changes.get(name)!.push(assignment.value);
    else changes.set(name, assignment.value ? [assignment.value] : []);
  }
  const targets = new Map<string, (readonly [string, string, string?])[]>();
  const alternatives = new Map<XmlElement, string[]>();
  const preserved = new Set<XmlElement>();
  for (const name of changes.keys()) {
    const definitions = [xmpWriteTags[name]!];
    for (const alias of xmpWriteAliases[name] ?? []) {
      let present = false;
      for (const description of descriptions) {
        resources.admit("work", description.attributes.length + description.children.length + 1);
        present ||= description.attributes.some(item => item.namespace === alias[0] && item.localName === alias[1])
          || description.children.some(item => item.namespace === alias[0] && item.localName === alias[1]);
      }
      if (present) definitions.push(alias);
    }
    targets.set(name, definitions);
    // Edit x-default in place so language alternatives retain their namespace scope.
    for (const [namespace, localName, container] of definitions) {
      if (container !== "Alt") continue;
      for (const description of descriptions) for (const property of description.children) {
        resources.admit("work", 1);
        if (property.namespace !== namespace || property.localName !== localName) continue;
        for (const child of property.children) {
          resources.admit("work", 1);
          if (child.namespace !== rdf || child.localName !== "Alt") continue;
          resources.admit("retained", 128);
          if (changes.get(name)!.length || child.children.some(item => {
            resources.admit("work", item.attributes.length + 1);
            if (item.namespace !== rdf || item.localName !== "li") return false;
            const language = item.attributes.find(attribute => attribute.namespace === "http://www.w3.org/XML/1998/namespace" && attribute.localName === "lang")?.value;
            return language && language !== "x-default";
          })) preserved.add(property);
          alternatives.set(child, changes.get(name)!);
        }
      }
    }
  }
  const matches = (element: { namespace: string; localName: string }): boolean => {
    resources.admit("work", changes.size * 192);
    return [...targets.values()].some(definitions => definitions.some(([namespace, localName]) => namespace === element.namespace && localName === element.localName));
  };
  const chunks: string[] = [];
  const append = (text: string): void => { resources.admit("retained", text.length * 2 + 32); chunks.push(text); };
  const pending: (XmlContent | string)[] = [...(root.epilog ?? [])].reverse();
  pending.push(root, ...[...(root.prolog ?? [])].reverse());
  // All output is UTF-8, including sources with an explicit XML declaration.
  if (root.declaration) append('<?xml version="1.0" encoding="UTF-8"?>');
  while (pending.length) {
    resources.admit("work", 64);
    const item = pending.pop()!;
    if (typeof item === "string") { append(item); continue; }
    if (item.kind !== "element") {
      if (item.kind === "comment") append("<!--" + item.text + "-->");
      else if (item.kind === "processing-instruction") append("<?" + item.target + " " + item.text + "?>");
      else append(root.prolog?.includes(item) || root.epilog?.includes(item) ? item.text : escape(item.text));
      continue;
    }
    resources.admit("work", descriptions.length);
    const description = descriptions.includes(item);
    append("<" + item.name);
    for (const attribute of item.attributes) {
      if (!description || !matches(attribute)) append(" " + attribute.name + '="' + escape(attribute.value) + '"');
    }
    append(">");
    pending.push("</" + item.name + ">");
    const alternative = alternatives.get(item);
    if (alternative) for (const value of alternative) {
      pending.push('<r:li xmlns:r="' + rdf + '" xml:lang="x-default">' + escape(value) + '</r:li>');
    }
    if (item === descriptions[0]) {
      for (const [name, values] of changes) {
        if (!values.length) continue;
        for (const [namespace, localName, container] of targets.get(name)!) {
          resources.admit("work", preserved.size);
          if ([...preserved].some(property => property.namespace === namespace && property.localName === localName)) continue;
          const text = values.map(value => {
            if ((name === "CreateDate" || name === "ModifyDate") && value[4] === ":" && value[7] === ":") {
              resources.admit("work", value.length);
              resources.admit("retained", value.length * 2);
              // Preserve wall-clock time, fractional seconds and the supplied offset.
              value = value.slice(0, 4) + "-" + value.slice(5, 7) + "-" + value.slice(8, 10)
                + (value[10] === " " ? "T" : value[10] ?? "") + value.slice(11);
            }
            return escape(value);
          });
          const content = container ? '<r:' + container + ' xmlns:r="' + rdf + '">' + text.map(value => '<r:li' + (container === "Alt" ? ' xml:lang="x-default"' : "") + ">" + value + "</r:li>").join("") + '</r:' + container + '>' : text[0]!;
          pending.push('<p:' + localName + ' xmlns:p="' + namespace + '">' + content + '</p:' + localName + '>');
        }
      }
    }
    for (let i = item.content.length - 1; i >= 0; i--) {
      const child = item.content[i]!;
      if (alternative && child.kind === "element" && child.namespace === rdf && child.localName === "li") {
        resources.admit("work", child.attributes.length);
        const language = child.attributes.find(attribute => attribute.namespace === "http://www.w3.org/XML/1998/namespace" && attribute.localName === "lang")?.value;
        if (!language || language === "x-default") continue;
      }
      if (!description || child.kind !== "element" || preserved.has(child) || !matches(child)) pending.push(child);
    }
  }
  const text = chunks.join("");
  resources.admit("retained", text.length * 5);
  // Validate generated values and XML characters before any filesystem publication.
  const result = new TextEncoder().encode(text);
  parse(result, resources);
  resources.admit("output", result.length);
  return result;
}
