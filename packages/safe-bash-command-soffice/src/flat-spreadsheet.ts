import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createStoredZipArchive, readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { escapeHtmlText } from "./html-escape.js";

const mime = "application/vnd.oasis.opendocument.spreadsheet";

/** Preserve mixed content and each element's namespace scope when moving ODF parts. */
function xml(element: XmlElement, signal: AbortSignal): string {
  signal.throwIfAborted();
  const attributes = element.attributes.filter(attr => attr.namespace !== "http://www.w3.org/2000/xmlns/");
  const namespaces = [...element.namespaces].filter(([prefix]) => prefix !== "xml");
  return `<${element.name}${namespaces.map(([prefix, uri]) => ` xmlns${prefix ? `:${prefix}` : ""}="${escapeHtmlText(uri)}"`).join("")}${attributes.map(attr => ` ${attr.name}="${escapeHtmlText(attr.value)}"`).join("")}>` +
    element.content.map(part => part.kind === "element" ? xml(part, signal) : part.kind === "text" || part.kind === "cdata" ? escapeHtmlText(part.text) : "").join("") + `</${element.name}>`;
}

export function flatSpreadsheet(bytes: Uint8Array, signal: AbortSignal): Uint8Array {
  const entries = readZipArchiveEntries(bytes), decoder = new TextDecoder();
  // Linked package resources cannot be omitted from a self-contained flat file.
  for (const name of entries.keys()) if (!["mimetype", "content.xml", "styles.xml", "meta.xml", "settings.xml", "META-INF/manifest.xml"].includes(name) && !name.endsWith("/"))
    throw new Error(`Unsupported FODS package resource: ${name}`);
  const roots = ["meta.xml", "settings.xml", "styles.xml", "content.xml"].flatMap(name => entries.has(name) ? [parseXml(decoder.decode(entries.get(name)))] : []);
  const children = roots.flatMap(root => root.children);
  const parts = ["meta", "settings", "scripts", "font-face-decls", "styles", "automatic-styles", "master-styles", "body"].flatMap(name => {
    const groups = children.filter(child => child.localName === name);
    if (!groups.length) return [];
    const first = groups[0]!;
    return [xml({...first, children: groups.flatMap(group => group.children), content: groups.flatMap(group => group.content)}, signal)];
  });
  return new TextEncoder().encode(`<?xml version="1.0" encoding="UTF-8"?><office:document xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" office:version="1.2" office:mimetype="${mime}">${parts.join("")}</office:document>`);
}

export function packagedSpreadsheet(bytes: Uint8Array, signal: AbortSignal): Uint8Array {
  const root = parseXml(new TextDecoder().decode(bytes));
  if (root.localName !== "document" || !root.children.some(child => child.localName === "body" && child.children.some(body => body.localName === "spreadsheet")))
    throw new Error("Invalid flat OpenDocument spreadsheet");
  const encode = (value: string) => new TextEncoder().encode(value);
  const part = (name: string, children: readonly string[]) => encode(`<?xml version="1.0" encoding="UTF-8"?><office:document-${name} xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" office:version="1.2">${root.children.filter(child => children.includes(child.localName)).map(child => xml(child, signal)).join("")}</office:document-${name}>`);
  return createStoredZipArchive({ mimetype: encode(mime),
    "content.xml": part("content", ["scripts", "font-face-decls", "automatic-styles", "body"]),
    "styles.xml": part("styles", ["font-face-decls", "styles", "automatic-styles", "master-styles"]),
    "meta.xml": part("meta", ["meta"]), "settings.xml": part("settings", ["settings"]),
    "META-INF/manifest.xml": encode(`<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.2"><manifest:file-entry manifest:full-path="/" manifest:media-type="${mime}"/>${["content.xml", "styles.xml", "meta.xml", "settings.xml"].map(name => `<manifest:file-entry manifest:full-path="${name}" manifest:media-type="text/xml"/>`).join("")}</manifest:manifest>`)
  });
}
