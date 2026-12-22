import { createZipCodec, type ZipLimits } from "@poe-code/office-package";
import { parseXmlStream, type XmlElement, type XmlContent } from "@poe-code/safe-fs/xml";
import { SsconvertError, type CapabilityContext } from "@poe-code/spreadsheet-engine/contracts";
import { decodeXlsxString, encodeXlsxString } from "@poe-code/spreadsheet-engine/codecs/xlsx-strings";
import { isUnicodeAlphanumeric } from "@poe-code/spreadsheet-engine/cli/unicode-alphanumeric";

const spreadsheet = new Set(["http://schemas.openxmlformats.org/spreadsheetml/2006/main", "http://purl.oclc.org/ooxml/spreadsheetml/main"]);
const types = new Map([
  ["application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml", "sheet"],
  ["application/vnd.openxmlformats-officedocument.spreadsheetml.chartsheet+xml", "sheet"],
  ["application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml", "strings"],
  ["application/vnd.openxmlformats-officedocument.spreadsheetml.comments+xml", "comments"],
  ["application/vnd.openxmlformats-package.core-properties+xml", "properties"],
  ["application/vnd.openxmlformats-officedocument.extended-properties+xml", "properties"],
  ["application/vnd.openxmlformats-officedocument.custom-properties+xml", "properties"],
  ["application/vnd.ms-excel.threadedcomments+xml", "threads"],
  ["application/vnd.ms-excel.person+xml", "persons"]
]);
const propertyNamespaces = new Set(["http://purl.org/dc/elements/1.1/", "http://schemas.openxmlformats.org/package/2006/metadata/core-properties",
  "http://schemas.openxmlformats.org/officeDocument/2006/extended-properties", "http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"]);
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
const escapeText = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll("\r", "&#13;");
const escapeAttribute = (value: string) => escapeText(value).replaceAll('"', "&quot;").replaceAll("\n", "&#10;").replaceAll("\t", "&#9;");

/** Edit text in the original OPC parts; never import, recalculate or regenerate a workbook. */
export async function replaceXlsxText(bytes: Uint8Array, replacement: { readonly search: string; readonly replacement: string }, context: CapabilityContext): Promise<Uint8Array> {
  const { search, replacement: value } = replacement, { limits, signal } = context;
  signal.throwIfAborted();
  if (!search) throw new SsconvertError("invalid-request", "Text replacement requires a nonempty search");
  let work = 0, nodes = 0;
  function charge(amount = 1) {
    signal.throwIfAborted(); work += amount;
    if (work > (limits.workbookWork ?? limits.operations)) throw new SsconvertError("resource-limit", "XLSX replacement work limit exceeded");
  }
  function bound(amount: number, maximum: number) {
    if (amount > maximum) throw new SsconvertError("resource-limit", "XLSX replacement bytes limit exceeded");
  }
  bound(bytes.length, limits.inputBytes); bound(search.length + value.length, limits.argumentBytes ?? limits.inputBytes);
  const bounds: ZipLimits = { maxArchiveBytes: Math.min(limits.inputBytes, limits.compressedBytes ?? Infinity),
    maxEntryBytes: limits.inflatedBytes ?? limits.inputBytes, maxTotalBytes: limits.inflatedBytes ?? limits.inputBytes,
    maxMembers: limits.zipEntries ?? limits.workbookNodes ?? Infinity, maxPathBytes: limits.inputBytes,
    maxDepth: limits.xmlDepth ?? 256, maxPaxBytes: limits.inputBytes, maxTextBytes: limits.workbookTextBytes ?? limits.inputBytes, chunkSize: 16384 };
  const zip = createZipCodec(undefined, { rejectDuplicateNames: true, zip64: true });
  const archive = await zip.readZipArchive(bytes, bounds, signal);
  const entries = new Map(archive.entries.map(entry => [entry.name, entry]));
  async function document(name: string) {
    const entry = entries.get(name);
    if (!entry) throw new SsconvertError("invalid-request", `Missing XLSX part: ${name}`);
    if (entry.size / Math.max(1, entry.data.length) > (limits.zipRatio ?? Infinity))
      throw new SsconvertError("resource-limit", "XLSX compression ratio limit exceeded");
    charge(entry.size);
    const data = new Uint8Array(entry.size); let offset = 0;
    for await (const chunk of zip.decodeZipEntry(entry, bounds, signal)) { data.set(chunk, offset); offset += chunk.length; }
    const encoding = data[0] === 255 && data[1] === 254 || data[0] === 60 && data[1] === 0 ? "UTF-16LE"
      : data[0] === 254 && data[1] === 255 || data[0] === 0 && data[1] === 60 ? "UTF-16BE" : "UTF-8";
    return parseXmlStream([new TextDecoder(encoding, { fatal: true }).decode(data)], { retainContent: true, expectedEncoding: encoding,
      maxDepth: limits.xmlDepth ?? 256, maxNodes: (limits.workbookNodes ?? Infinity) - nodes,
      maxTextLength: limits.workbookTextBytes ?? limits.inputBytes,
      maxAttributes: limits.workbookNodes ?? Infinity, onElement() { nodes++; charge(); } }, async units => { charge(units); });
  }
  const contentTypes = await document("[Content_Types].xml");
  if (contentTypes.localName !== "Types" || contentTypes.namespace !== "http://schemas.openxmlformats.org/package/2006/content-types")
    throw new SsconvertError("invalid-request", "Invalid XLSX content types");
  const parts = new Map<string, string>();
  for (const node of contentTypes.children) {
    if (node.namespace !== contentTypes.namespace || node.localName !== "Override") continue;
    const kind = types.get(attr(node, "ContentType") ?? ""), name = attr(node, "PartName");
    if (kind && name?.startsWith("/")) parts.set(name.slice(1), kind);
  }
  if (![...parts.values()].includes("sheet")) throw new SsconvertError("invalid-request", "No XLSX worksheets found");
  const word = (point: number | undefined) => point !== undefined && (point === 95 || isUnicodeAlphanumeric(point) || point >= 0x300 && point <= 0x36f);
  function matches(text: string): number[] {
    charge(text.length); const found: number[] = [];
    for (let at = 0; at < text.length;) {
      const index = text.indexOf(search, at); if (index < 0) break;
      charge(search.length); const before = index > 1 && text.charCodeAt(index - 1) >= 0xdc00 && text.charCodeAt(index - 1) <= 0xdfff ? index - 2 : index - 1;
      if (!word(text.codePointAt(before)) && !word(text.codePointAt(index + search.length))) found.push(index);
      at = index + search.length;
    }
    bound(text.length + found.length * Math.max(0, value.length - search.length), limits.outputBytes);
    return found;
  }
  function replace(text: string, insert = value): string {
    const positions = matches(text); let result = "", start = 0;
    bound(text.length + positions.length * Math.max(0, insert.length - search.length), limits.outputBytes);
    for (const at of positions) { result += text.slice(start, at) + insert; start = at + search.length; }
    return positions.length ? result + text.slice(start) : text;
  }
  function formula(text: string): string {
    let result = "";
    for (let at = 0; at < text.length;) {
      charge(); const start = at, quote = text[at++];
      if (quote === '"' || quote === "'") {
        let literal = "", closed = false;
        while (at < text.length) {
          charge(); const c = text[at++];
          if (c === quote) { if (text[at] === quote) { literal += quote; at++; } else { closed = true; break; } }
          else literal += c;
        }
        result += quote === '"' && closed ? '"' + replace(literal).replaceAll('"', '""') + '"' : text.slice(start, at);
      } else if (quote === "[") {
        let depth = 1;
        while (at < text.length && depth) { charge(); const c = text[at++]; if (c === "[") depth++; if (c === "]") depth--; }
        result += text.slice(start, at);
      } else result += quote;
    }
    return result;
  }
  function header(text: string): string {
    let result = "", start = 0;
    for (let at = 0; at < text.length;) {
      charge(); if (text[at] !== "&") { at++; continue; }
      result += replace(text.slice(start, at), value.replaceAll("&", "&&"));
      const control = at++, code = text[at++];
      if (code === '"') { while (at < text.length && text[at++] !== '"') charge(); }
      else if (code === "K") at = Math.min(text.length, at + 6);
      else if (code !== undefined && code >= "0" && code <= "9") while (text[at] !== undefined && text[at]! >= "0" && text[at]! <= "9") { charge(); at++; }
      result += text.slice(control, at); start = at;
    }
    return result + replace(text.slice(start), value.replaceAll("&", "&&"));
  }
  let changed = false, outputInflated = 0;
  for (const [name, kind] of parts) {
    const root = await document(name), texts = new Map<XmlElement, string>(), attributes = new Map<XmlElement, Map<string, string>>();
    function edit(node: XmlElement, transform = replace, escaped = true) {
      const original = escaped ? decodeXlsxString(node.text) : node.text, next = transform(original);
      if (original !== next) texts.set(node, escaped ? encodeXlsxString(next) : next);
    }
    function rich(node: XmlElement) {
      const spans = node.children.flatMap(child => child.namespace !== node.namespace ? [] : child.localName === "t" ? [child]
        : child.localName === "r" ? child.children.filter(c => c.namespace === node.namespace && c.localName === "t") : []);
      const values = spans.map(s => decodeXlsxString(s.text)), joined = values.join(""), positions = matches(joined);
      const starts: number[] = []; let offset = 0;
      for (const text of values) { starts.push(offset); offset += text.length; }
      for (const position of positions.reverse()) {
        for (let i = values.length - 1; i >= 0; i--) {
          charge(); const start = starts[i]!, end = start + decodeXlsxString(spans[i]!.text).length;
          if (end <= position || start >= position + search.length) continue;
          values[i] = values[i]!.slice(0, Math.max(0, position - start)) + (position >= start ? value : "") + values[i]!.slice(Math.max(0, position + search.length - start));
        }
      }
      spans.forEach((span, i) => { if (values[i] !== decodeXlsxString(span.text)) texts.set(span, encodeXlsxString(values[i]!)); });
    }
    function visit(node: XmlElement, parent?: XmlElement) {
      charge(); const ss = spreadsheet.has(node.namespace);
      if (ss && (kind === "sheet" || kind === "strings" || kind === "comments")) {
        if (["si", "is"].includes(node.localName) || node.localName === "text" && parent?.localName === "comment") rich(node);
        else if (node.localName === "author" || node.localName === "v" && parent?.localName === "c" && attr(parent, "t") === "str") edit(node);
        else if (["f", "formula", "formula1", "formula2"].includes(node.localName)) edit(node, formula);
        else if (parent?.localName === "headerFooter" && ["oddHeader", "oddFooter", "evenHeader", "evenFooter", "firstHeader", "firstFooter"].includes(node.localName)) edit(node, header);
        if (node.localName === "dataValidation") for (const attribute of node.attributes) if (["prompt", "promptTitle", "error", "errorTitle"].includes(attribute.name)) {
          const next = replace(decodeXlsxString(attribute.value));
          if (next !== decodeXlsxString(attribute.value)) { if (!attributes.has(node)) attributes.set(node, new Map()); attributes.get(node)!.set(attribute.name, encodeXlsxString(next)); }
        }
      } else if (kind === "properties" && !node.children.length && propertyNamespaces.has(node.namespace)) {
        if (!node.namespace.endsWith("docPropsVTypes") || ["lpstr", "lpwstr", "bstr"].includes(node.localName)) edit(node, replace, false);
      } else if (kind === "threads" && node.namespace === "http://schemas.microsoft.com/office/spreadsheetml/2018/threadedcomments" && node.localName === "text") edit(node);
      else if (kind === "persons" && node.namespace === "http://schemas.microsoft.com/office/spreadsheetml/2018/threadedcomments" && node.localName === "person") {
        const display = attr(node, "displayName"); if (display !== undefined) { const next = replace(display); if (next !== display) attributes.set(node, new Map([["displayName", next]])); }
      }
      for (const child of node.children) visit(child, node);
    }
    visit(root);
    if (!texts.size && !attributes.size) continue;
    let serialized = "";
    function emit(text: string) { charge(text.length); bound(serialized.length + text.length, limits.outputBytes); serialized += text; }
    function serialize(node: XmlContent) {
      charge();
      if (node.kind === "element") {
        const edited = texts.get(node); emit("<" + node.name);
        for (const attribute of node.attributes) emit(` ${attribute.name}="${escapeAttribute(attributes.get(node)?.get(attribute.name) ?? attribute.value)}"`);
        if (edited !== undefined && node.localName === "t" && edited.trim() !== edited && attr(node, "xml:space") === undefined) emit(' xml:space="preserve"');
        emit(">");
        if (edited !== undefined) emit(escapeText(edited)); else for (const child of node.content) serialize(child);
        emit("</" + node.name + ">");
      } else if (node.kind === "comment") emit("<!--" + node.text + "-->");
      else if (node.kind === "processing-instruction") emit("<?" + node.target + (node.text ? " " + node.text : "") + "?>");
      else if (node.kind === "cdata") emit("<![CDATA[" + node.text + "]]>");
      else emit(escapeText(node.text));
    }
    // The rewritten part is UTF-8 regardless of its original XML encoding.
    if (root.declaration) emit('<?xml version="1.0" encoding="UTF-8"?>');
    for (const node of root.prolog ?? []) serialize(node);
    serialize(root);
    for (const node of root.epilog ?? []) serialize(node);
    const output = new TextEncoder().encode(serialized); bound(output.length, limits.outputBytes); outputInflated += output.length;
    bound(outputInflated, limits.inflatedBytes ?? limits.outputBytes);
    const entry = entries.get(name)!;
    const next = await zip.makeZipEntry(name, output, { modified: entry.modified, mode: entry.mode, directory: entry.directory,
      symlink: entry.symlink, compression: entry.method === 8 ? "deflate" : "store" }, { ...bounds, maxArchiveBytes: limits.outputBytes, maxEntryBytes: limits.outputBytes }, signal);
    entries.set(name, { ...entry, data: next.data, size: next.size, method: next.method, crc32: next.crc32 }); changed = true;
  }
  if (!changed) { bound(bytes.length, limits.outputBytes); return new Uint8Array(bytes); }
  return zip.writeZipArchive({ ...archive, entries: [...entries.values()] }, { ...bounds, maxArchiveBytes: limits.outputBytes, maxEntryBytes: limits.outputBytes, maxTotalBytes: limits.inflatedBytes ?? limits.outputBytes }, signal);
}
