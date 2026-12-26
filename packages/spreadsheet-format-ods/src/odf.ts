import { odfExcelPower } from "./odf-power.js";
import { odfExcelTrig } from "./odf-trig.js";
import { xlsxConditionalRegions } from "@poe-code/xlsx-ast/xlsx-conditional";
import { xlsxValidationRegions } from "@poe-code/xlsx-ast/xlsx-validations";
import { readOdfStyleDefinitions } from "@poe-code/spreadsheet-engine/codecs/odf-read-styles";
import { odfRangeAddresses } from "./odf-statistical.js";
import { createOdfXmlStorage } from "./odf-xml-storage.js";
import { createOdfSource } from "./odf-source.js";
import { createAxisStorage } from "@poe-code/spreadsheet-engine/workbook/axis-storage";
import { snapshotRecords } from "@poe-code/spreadsheet-ast/model";
import { createOdfXmlTape } from "./odf-xml-tape.js";
import type { WorkbookSource } from "@poe-code/spreadsheet-engine/codecs/types";
import { ownWorkbookSource } from "@poe-code/spreadsheet-engine/workbook/source";
import { IntegerTable } from "@poe-code/safe-fs/storage";
import { encodeTextStream } from "@poe-code/spreadsheet-engine/encoding/encode-stream";
import { ownedRangeSource } from "@poe-code/spreadsheet-engine/range-input";
import { decryptOdfEntries } from "./odf-encryption.js";
import { createZipCodec, ZipWriteChain, CodecError, createStoredZipEntries, ZipStorageFailure, type ZipLimits, type ZipEntry, type ZipStreamEntry, type ZipSource } from "@poe-code/office-package";
import { parseXmlStream, XmlLimitError, type XmlElement, type XmlContent } from "@poe-code/safe-fs/xml";
import { SsconvertError, type CapabilityContext, type RangeSource } from "@poe-code/spreadsheet-engine/contracts";
import { MAX_SHEET_SIZE, DEFAULT_SHEET_SIZE, formatA1, type Workbook, type Sheet, type Cell,
  type CellValue, type ImportedValue, type UnsupportedRecord, type AxisMetadata, type Range,
  type NamedExpression, type FormulaGroup } from "@poe-code/spreadsheet-ast";
import { foldSheetName } from "@poe-code/spreadsheet-ast/case-fold";
import { parseExpression } from "@poe-code/spreadsheet-engine/formulas/parser";
import { quotedLabelText } from "@poe-code/spreadsheet-engine/formulas/quoted-labels";
import { prepareOdfFormulaLabels } from "./odf-formula-labels.js";
import { visitFormula } from "@poe-code/spreadsheet-engine/formulas/rewriting";
import { gnumericGrammar, odfGrammar, internalOdfGrammar, legacyOpenOfficeGrammar } from "@poe-code/spreadsheet-engine/formulas/conventions";
import { serializeExpression, quoteNativeSheet, quoteFormulaString } from "@poe-code/spreadsheet-engine/formulas/serialization";
import { translateOdfHyperlink } from "@poe-code/spreadsheet-engine/codecs/odf-hyperlinks";
import { dateSerial, gregorian } from "@poe-code/spreadsheet-engine/formulas/functions/dates";
import { converterLocale } from "@poe-code/spreadsheet-engine/locale/runtime";
import { odfReaderStates } from "./odf-schema.js";
import { odfHyperlinkStyle, odfCellStyle, odfSheetMetadata, odfConditionalRegions, odfDatabaseRanges, readOdfAnnotation } from "./odf-metadata.js";
import { readOdfLabelRanges } from "./odf-label-ranges.js";
import { createOdfXml, odfObject, odfAttributes, odfChildren, odfNamespaces, odfEncryptionNamespace, upgradeOdfAnnotation, type OdfAttributes } from "@poe-code/spreadsheet-engine/codecs/odf-write-support";
import { encryptOdfParts, odfEncryptionProfiles, type OdfEncryptionProfile } from "./odf-encrypted-write.js";
import { exportOptionPairs } from "@poe-code/spreadsheet-engine/cli/export-options";
import { renderCellText } from "@poe-code/spreadsheet-engine/formatting/cell-text";
import { createOdfStyles, odfPrintProperties, odfPrintHeaders } from "./odf-write-styles.js";
import { createOdfStyleDefinitions } from "./odf-style-definitions.js";
import { odfWriterFunctionNames } from "./odf-function-names.js";
import { writeOdfRegion } from "./odf-write-regions.js";
import type { FormulaNode } from "@poe-code/spreadsheet-engine/formulas/ast";
import { serialDate } from "@poe-code/spreadsheet-engine/formulas/functions/dates";
import { readOdfFontFaces, createOdfTextReader, writeOdfRichText } from "./odf-rich-text.js";
import { readOdfScriptPosition } from "./odf-text-position.js";
import { readGnumericRichText } from "@poe-code/spreadsheet-engine/codecs/gnumeric-rich-text";
import { readOdfViews, writeOdfSettings } from "./odf-views.js";

const urn = "urn:oasis:names:tc:opendocument:xmlns:";
const namespaces: Readonly<Record<string, readonly string[]>> = {
  OO_NS_OFFICE: [urn + "office:1.0", "http://openoffice.org/2000/office"],
  OO_NS_TABLE: [urn + "table:1.0", "http://openoffice.org/2000/table"],
  OO_NS_TEXT: [urn + "text:1.0", "http://openoffice.org/2000/text"],
  OO_NS_STYLE: [urn + "style:1.0", "http://openoffice.org/2000/style"],
  OO_NS_LOEXT: [odfEncryptionNamespace],
  OO_NS_NUMBER: [urn + "datastyle:1.0", "http://openoffice.org/2000/datastyle"],
  OO_NS_DRAW: [urn + "drawing:1.0", "http://openoffice.org/2000/drawing"],
  OO_NS_CHART: [urn + "chart:1.0", "http://openoffice.org/2000/chart"],
  OO_NS_CHART_OOO: ["http://openoffice.org/2010/chart"],
  OO_NS_DC: ["http://purl.org/dc/elements/1.1/"],
  OO_NS_META: [urn + "meta:1.0", "http://openoffice.org/2000/meta"],
  OO_NS_SVG: [urn + "svg-compatible:1.0", "http://www.w3.org/2000/svg"],
  OO_NS_FORM: [urn + "form:1.0", "http://openoffice.org/2000/form"],
  OO_NS_SCRIPT: [urn + "script:1.0", "http://openoffice.org/2000/script"],
  OO_NS_LOCALC_EXT: ["urn:org:documentfoundation:names:experimental:calc:xmlns:calcext:1.0"],
  OO_GNUM_NS_EXT: ["http://www.gnumeric.org/odf-extension/1.0"]
};
const office = namespaces.OO_NS_OFFICE!, table = namespaces.OO_NS_TABLE!, text = namespaces.OO_NS_TEXT!,
  style = namespaces.OO_NS_STYLE!;
const mimeVersions = new Map([
  ["application/vnd.oasis.opendocument.spreadsheet", false],
  ["application/vnd.oasis.opendocument.spreadsheet-template", false],
  ["application/vnd.sun.xml.calc", true], ["application/vnd.sun.xml.calc.template", true]
]);
const edges = Object.fromEntries(Object.entries(odfReaderStates).map(([name, source]) => {
  const map = new Map<string, string[][]>();
  for (const line of source.split("\n")) {
    const fields = line.split(" "), key = fields[0] + ":" + fields[3], list = map.get(key) ?? [];
    list.push(fields); map.set(key, list);
  }
  return [name, map];
}));
function invalid(message: string): never { throw new SsconvertError("io", `E Invalid OpenDocument: ${message}`); }
function limit(message: string): never { throw new SsconvertError("resource-limit", `ssconvert OpenDocument ${message} limit exceeded`); }
function attr(node: XmlElement | undefined, name: string, ns: readonly string[] = table): string | undefined {
  return node?.attributes.find(a => a.localName === name && ns.includes(a.namespace))?.value;
}
function children(node: XmlElement | undefined, name: string, ns: readonly string[] = table): XmlElement[] {
  return node?.children.filter(c => c.localName === name && ns.includes(c.namespace)) ?? [];
}
function integer(value: string | undefined, fallback = 1): number {
  const result = value === undefined ? fallback : Number(value);
  if (!Number.isSafeInteger(result) || result < 0) invalid("invalid repeat/span count"); return result;
}
function data(node: XmlElement): ImportedValue {
  return { name: node.localName, namespace: node.namespace, attributes: node.attributes.filter(a =>
    a.namespace !== "http://www.w3.org/2000/xmlns/").map(a => ({ name: a.localName, namespace: a.namespace, value: a.value })),
  text: node.text, children: node.children.map(data), ...(node.children.length ? { content: node.content.flatMap<ImportedValue>(c =>
    c.kind === "text" || c.kind === "cdata" ? [{ kind: "text", text: c.text }] : c.kind === "element" ? [{ kind: "element", index: node.children.indexOf(c) }] : []) } : {}) };
}
function record(node: XmlElement, extra: Readonly<Record<string, ImportedValue>> = {}): UnsupportedRecord {
  return { source: "Gnumeric_OpenCalc:openoffice", kind: node.localName, disposition: "retained", data: { xml: data(node), ...extra } };
}
async function warning(message: string, context: CapabilityContext, code = "odf-import-warning") {
  const rendered = converterLocale(context.environment) === "C"
    ? Array.from(message, c => c.codePointAt(0)! < 128 ? c : "?").join("") : message;
  await context.diagnostic?.({ code, severity: "warning", message, bytes: new TextEncoder().encode(rendered) });
}
function bounds(context: CapabilityContext): ZipLimits {
  return { maxArchiveBytes: Math.min(context.limits.inputBytes, context.limits.compressedBytes ?? context.limits.inputBytes), maxEntryBytes: Math.min(context.limits.inputBytes, context.limits.inflatedBytes ?? context.limits.inputBytes),
    maxTotalBytes: Math.min(context.limits.inputBytes, context.limits.inflatedBytes ?? context.limits.inputBytes), maxMembers: context.limits.zipEntries ?? context.limits.workbookNodes ?? Infinity,
    maxPathBytes: Infinity, maxDepth: context.limits.xmlDepth ?? Infinity, maxPaxBytes: context.limits.inputBytes,
    maxTextBytes: context.limits.workbookTextBytes ?? context.limits.inputBytes, chunkSize: 16384 };
}
function admitPackageEntry(entry: ZipEntry | ZipStreamEntry, context: CapabilityContext): boolean {
  const compressedSize = "compressedSize" in entry ? entry.compressedSize : entry.data.length;
  if (entry.size > (context.limits.zipRatio ?? Infinity) * Math.max(1, compressedSize)) limit("ZIP ratio");
  if (entry.directory) return false;
  if (entry.symlink || entry.name.startsWith("/") || entry.name.includes("\\")
    || entry.name.split("/").some(c => !c || c === "." || c === "..")) invalid("noncanonical ZIP member");
  return true;
}
function packageEntries(members: readonly (ZipEntry | ZipStreamEntry)[], context: CapabilityContext) {
  const entries = new Map<string, ZipEntry | ZipStreamEntry>();
  for (const entry of members) if (admitPackageEntry(entry, context)) entries.set(entry.name, entry);
  return entries;
}
async function openPackage(bytes: Uint8Array | RangeSource, context: CapabilityContext) {
  context.signal.throwIfAborted();
  const zip = createZipCodec(undefined, { rejectDuplicateNames: true, zip64: true }), limits = bounds(context);
  let source: ZipSource | undefined;
  if (!(bytes instanceof Uint8Array)) {
    const read = bytes.read.bind(bytes);
    source = ownedRangeSource({ size: bytes.size, async read(position, maximum, options) {
      try { return await read(position, maximum, options); }
      catch (error) { throw new ZipStorageFailure(error); }
    } }, context.signal, () => context.signal.throwIfAborted(), context.own);
  }
  let current: { readonly size: number; get(name: string): ZipEntry | ZipStreamEntry | undefined | Promise<ZipStreamEntry | undefined> };
  let memberCount: number, close = async () => {};
  if (source && context.createWorkingStorage) {
    const stored = createStoredZipEntries(context.createWorkingStorage.bind(context), source);
    close = stored.close;
    let count = 0;
    try {
      const summary = await zip.readZipArchive(source, limits, context.signal, {
        storage: stored.storage, async onEntry(entry) {
          if (admitPackageEntry(entry, context)) { await stored.set(entry); count++; }
        }
      });
      memberCount = summary.members;
    } catch (error) { await close(); throw error; }
    current = { get: stored.get, size: count };
  } else {
    const archive = source ? await zip.readZipArchive(source, limits, context.signal) :
      await zip.readZipArchive(new Uint8Array(bytes as Uint8Array), limits, context.signal);
    memberCount = archive.entries.length;
    current = packageEntries(archive.entries, context);
  }
  const entries = {
    get size() { return current.size; },
    async get(name: string) { return current.get(name); },
    async has(name: string) { return await current.get(name) !== undefined; }
  };
  try {
    const protectedBuffers = await entries.has("encrypted-package") ? new Set<Uint8Array>() : undefined;
    if (protectedBuffers) context.own(() => { for (const buffer of protectedBuffers) buffer.fill(0); });
    let decoded = 0, nodes = 0, textBytes = 0, work = 0;
    function charge(amount = 1) {
      context.signal.throwIfAborted();
      if (amount > (context.limits.workbookWork ?? Infinity) - work) limit("work"); work += amount;
    }
    const buffers = new Map<string, Uint8Array>();
    const admitted = new Set<string>();
    async function* decodedChunks(name: string): AsyncGenerator<Uint8Array> {
      const cached = buffers.get(name);
      if (cached) {
        for (let offset = 0; offset < cached.length; offset += limits.chunkSize) {
          context.signal.throwIfAborted();
          yield cached.subarray(offset, offset + limits.chunkSize);
        }
        return;
      }
      const entry = await entries.get(name); if (!entry) invalid(`missing part '${name}'`);
      const first = !admitted.has(name);
      for await (const chunk of zip.decodeZipEntry(entry, limits, context.signal)) {
        try {
          if (first) {
            if (chunk.length > limits.maxTotalBytes - decoded) limit("decoded bytes");
            decoded += chunk.length;
            charge(chunk.length);
          }
          yield chunk;
        } finally { if (protectedBuffers) chunk.fill(0); }
      }
      admitted.add(name);
    }
    async function read(name: string) {
      const cached = buffers.get(name); if (cached) return cached;
      const chunks: Uint8Array[] = []; let length = 0;
      for await (const chunk of decodedChunks(name)) {
        const owned = new Uint8Array(chunk);
        protectedBuffers?.add(owned);
        length += owned.length; chunks.push(owned);
      }
      const result = new Uint8Array(length); let offset = 0;
      protectedBuffers?.add(result);
      for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.length; }
      buffers.set(name, result); return result;
    }
    async function document(name: string, streamElements?: import("@poe-code/safe-fs/xml").XmlStreamLimits["streamElements"]) {
      const xmlLimits = { expectedEncoding: "UTF-8" as "UTF-8" | "UTF-16LE" | "UTF-16BE",
        ...(streamElements ? { streamElements } : {}), retainContent: true, maxDepth: context.limits.xmlDepth ?? Infinity, maxNodes: (context.limits.workbookNodes ?? Infinity) - nodes,
        maxAttributes: context.limits.workbookNodes ?? Infinity, maxTextLength: limits.maxTextBytes,
        onElement() { nodes++; charge(); } };
      async function* text() {
        const prefix = new Uint8Array(2); let length = 0, decoder: TextDecoder | undefined;
        for await (const chunk of decodedChunks(name)) {
          if (chunk.length > (context.limits.workbookTextBytes ?? limits.maxTotalBytes) - textBytes) limit("XML text");
          textBytes += chunk.length;
          let offset = 0;
          if (!decoder) {
            while (length < 2 && offset < chunk.length) prefix[length++] = chunk[offset++]!;
            if (length < 2) continue;
            if (prefix[0] === 255 && prefix[1] === 254 || prefix[0] === 60 && prefix[1] === 0) xmlLimits.expectedEncoding = "UTF-16LE";
            if (prefix[0] === 254 && prefix[1] === 255 || prefix[0] === 0 && prefix[1] === 60) xmlLimits.expectedEncoding = "UTF-16BE";
            decoder = new TextDecoder(xmlLimits.expectedEncoding, { fatal: true });
            yield decoder.decode(prefix, { stream: true });
          }
          yield decoder.decode(chunk.subarray(offset), { stream: true });
        }
        yield decoder ? decoder.decode() : new TextDecoder("UTF-8", { fatal: true }).decode(prefix.subarray(0, length));
      }
      let ticks = 0;
      return parseXmlStream(text(), xmlLimits, async units => {
        charge(units);
        if (units && ++ticks % 64 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
      });
    }
    async function prefix(name: string, maximum: number) {
      const bytes = new Uint8Array(maximum); let length = 0;
      // Drain the member even after the prefix is complete: CRC and declared
      // size validation apply to probes as well as full document readers.
      for await (const chunk of decodedChunks(name)) {
        const count = Math.min(chunk.length, maximum - length);
        bytes.set(chunk.subarray(0, count), length); length += count;
      }
      return bytes.subarray(0, length);
    }
    async function version(fallback: boolean | undefined): Promise<boolean | undefined> {
      if (await entries.has("mimetype")) return mimeVersions.get(new TextDecoder().decode(await prefix("mimetype", 2048)));
      if (await entries.has("content.xml") && new TextDecoder().decode(await prefix("content.xml", 512)).includes(office[0]!)) return false;
      return fallback;
    }
    function retainText(amount: number) {
      if (amount > (context.limits.workbookTextBytes ?? limits.maxTotalBytes) - textBytes) limit("retained text");
      textBytes += amount;
    }
    async function decrypt(manifest: XmlElement) {
      const wrapped = await entries.has("encrypted-package");
      const outerMime = wrapped && await entries.has("mimetype") ? await read("mimetype") : undefined;
      if (wrapped) {
        const declared = attr(manifest.children[0], "media-type", [urn + "manifest:1.0"]);
        if (!outerMime || declared !== new TextDecoder().decode(outerMime)
          || !["application/vnd.oasis.opendocument.spreadsheet", "application/vnd.oasis.opendocument.spreadsheet-template"].includes(declared))
          invalid("inconsistent encrypted package media type");
      }
      const plaintext = await decryptOdfEntries(manifest, entries, read, context, charge, limits.maxTotalBytes - decoded, limits.maxEntryBytes);
      if (wrapped) {
        const inner = plaintext.get("encrypted-package");
        if (!inner || plaintext.size !== 1) invalid("missing encrypted package declaration");
        decoded += inner.length;
        const innerBytes = new Uint8Array(inner); protectedBuffers!.add(innerBytes);
        const remainingMembers = limits.maxMembers - memberCount;
        if (remainingMembers < 1) limit("ZIP members");
        const unpacked = await zip.readZipArchive(innerBytes, { ...limits,
          maxMembers: remainingMembers, maxTotalBytes: limits.maxTotalBytes - decoded }, context.signal);
        // Retain the codec's owned member bytes and metadata for disposal.
        for (const entry of unpacked.entries) {
          for (const buffer of [entry.data, entry.rawName, entry.localName, entry.comment, entry.localExtra, entry.centralExtra])
            if (buffer) protectedBuffers!.add(buffer);
        }
        protectedBuffers!.add(unpacked.comment);
        const innerEntries = packageEntries(unpacked.entries, context);
        if (innerEntries.has("encrypted-package")) invalid("nested encrypted package");
        current = innerEntries; buffers.clear(); admitted.clear();
        if (!await entries.has("mimetype")) invalid("missing inner package media type");
        const innerMime = await read("mimetype");
        if (innerMime.length !== outerMime!.length || !innerMime.every((byte, index) => byte === outerMime![index]))
          invalid("inconsistent encrypted package media type");
        return;
      }
      for (const [name, bytes] of plaintext) { decoded += bytes.length; buffers.set(name, bytes); }
    }
    return { entries, read, document, version, charge, retainText, decrypt, close };
  } catch (error) { await close(); throw error; }
}
function failure(error: unknown, context: CapabilityContext): never {
  context.signal.throwIfAborted();
  if (error instanceof ZipStorageFailure) throw error.cause;
  if (error instanceof SyntaxError && error.message === "Invalid XML: DTD and entity declarations are forbidden")
    throw new SsconvertError("capability-denied", "ssconvert host denies XML DTD and entity declarations");
  if (error instanceof SsconvertError) throw error;
  if (error instanceof XmlLimitError || error instanceof CodecError && error.code === "resource-limit") limit("package");
  invalid(error instanceof Error ? error.message : "invalid package");
}
export async function probeOdf(bytes: Uint8Array | RangeSource, context: CapabilityContext): Promise<boolean> {
  try {
    const name = context.inputFilename?.toLowerCase(), old = name?.endsWith(".sxc") || name?.endsWith(".stc");
    const pkg = await openPackage(bytes, context);
    try { return await pkg.version(old ? true : undefined) !== undefined; }
    finally { await pkg.close(); }
  } catch (error) {
    context.signal.throwIfAborted();
    if (error instanceof CodecError && error.code === "invalid-package" || error instanceof SsconvertError && error.code === "io") return false;
    return failure(error, context);
  }
}
async function recognize(root: XmlElement, schema: string, context: CapabilityContext, charge: (n?: number) => void, stored?: ReturnType<typeof createOdfXmlStorage>): Promise<XmlElement> {
  const states = edges[schema]!;
  async function visit(node: XmlElement, state: string, ancestors: readonly string[]): Promise<XmlElement | undefined> {
    charge();
    const edge = states.get(state + ":" + node.localName)?.find(e => namespaces[e[2]!]!.includes(node.namespace));
    if (!edge) {
      if (Object.values(namespaces).some(ns => ns.includes(node.namespace)))
        await warning(`Unexpected element '${node.name}' in state : \n\t${ancestors.join(" -> ")}\n`, context, "odf-unknown-element");
      return undefined;
    }
    if (stored?.has(node)) {
      const result: XmlElement = { ...node, children: [], content: [], text: "" };
      for await (const item of stored.content(node)) {
        const accepted = item.kind === "element" ? await visit(item, edge[1]!, [...ancestors, node.localName]) : item;
        if (accepted) await stored.append(result, [accepted]);
      }
      return result;
    }
    const accepted: XmlElement[] = [], replacements = new Map<XmlElement, XmlElement>();
    for (const child of node.children) {
      const result = await visit(child, edge[1]!, [...ancestors, node.localName]); if (result) { accepted.push(result); replacements.set(child, result); }
    }
    return { ...node, children: accepted, content: node.content.flatMap<XmlContent>(c => c.kind !== "element" ? [c] : replacements.has(c) ? [replacements.get(c)!] : []) };
  }
  const accepted = await visit(root, "START", []);
  if (!accepted) invalid(`unrecognized ${schema} root`);
  return accepted;
}
function paragraphs(node: XmlElement, charge: (n?: number) => void): string | undefined {
  const p = children(node, "p", text); if (!p.length) return undefined;
  function inline(node: XmlElement): string {
    let result = "";
    for (const c of node.content) {
      charge();
      if (c.kind === "text" || c.kind === "cdata") result += c.text;
      else if (c.kind === "element" && text.includes(c.namespace)) {
        if (c.localName === "s") { const count = integer(attr(c, "c", text)); charge(count); result += " ".repeat(count); }
        else if (c.localName === "tab" || c.localName === "tab-stop") result += "\t";
        else if (c.localName === "line-break") result += "\n";
        else if (["span", "a"].includes(c.localName)) result += inline(c);
      }
    }
    return result;
  }
  return p.map(inline).join("\n");
}
function durationValue(source: string, charge: (n?: number) => void): number | undefined {
  charge(source.length);
  const negative = source[0] === "-";
  let offset = negative ? 1 : 0;
  if (source[offset++] !== "P") return undefined;
  let time = false, previous = -1, components = 0, seconds = 0;
  while (offset < source.length) {
    if (source[offset] === "T") {
      if (time || ++offset === source.length) return undefined;
      time = true;
      continue;
    }
    const start = offset;
    while (source[offset] !== undefined && source[offset]! >= "0" && source[offset]! <= "9") offset++;
    if (start === offset) return undefined;
    const fractional = source[offset] === ".";
    if (fractional) {
      const decimalStart = ++offset;
      while (source[offset] !== undefined && source[offset]! >= "0" && source[offset]! <= "9") offset++;
      if (offset === decimalStart) return undefined;
    }
    const amount = Number(source.slice(start, offset)), unit = source[offset++];
    const order = "DHMS".indexOf(unit ?? "?");
    // Calendar years/months have no fixed length in spreadsheet day fractions.
    if (order <= previous || order < 0 || (time ? unit === "D" : unit !== "D") || fractional && unit !== "S")
      return undefined;
    previous = order;
    components++;
    seconds += amount * [86400, 3600, 60, 1][order]!;
    if (!Number.isFinite(seconds)) return undefined;
  }
  if (!components) return undefined;
  return seconds === 0 ? 0 : (negative ? -seconds : seconds) / 86400;
}
function typedValue(node: XmlElement, legacy: boolean, dateSystem: "1900" | "1904", charge: (n?: number) => void): CellValue | undefined {
  // Calc stores errors as displayed text alongside an empty string cache.
  if (attr(node, "value-type", namespaces.OO_NS_LOCALC_EXT) === "error")
    return { kind: "error", value: paragraphs(node, charge) ?? "#VALUE!" };
  const ns = legacy ? table : office;
  // Attribute order is observable: OpenCalc takes the first successfully parsed value.
  for (const a of node.attributes) {
    if (!ns.includes(a.namespace)) continue;
    if (a.localName === "value") { const n = Number(a.value); if (Number.isFinite(n)) return { kind: "number", value: n }; }
    if (a.localName === "boolean-value") return { kind: "boolean", value: a.value.toLowerCase() !== "false" && a.value !== "0" };
    if (a.localName === "string-value") return { kind: "string", value: a.value };
    if (a.localName === "date-value") {
      const parts = a.value.split("T"), date = parts[0]!.split("-").map(Number);
      if (date.length !== 3 || date.some(n => !Number.isInteger(n))) continue;
      const d = gregorian(date[0]!, date[1]!, date[2]!);
      if (d.getUTCFullYear() !== date[0] || d.getUTCMonth() + 1 !== date[1] || d.getUTCDate() !== date[2]) continue;
      let fraction = 0, format = "yyyy/mm/dd";
      if (parts[1]) {
        const time = parts[1].split(":"); const seconds = parseFloat(time[2] ?? "");
        const hour = Number(time[0]), minute = Number(time[1]);
        if (time.length >= 3 && Number.isInteger(hour) && Number.isInteger(minute) && Number.isFinite(seconds)) {
          fraction = (hour + minute / 60 + seconds / 3600) / 24;
          format = "yyyy/mm/dd hh:mm:ss";
        }
      }
      return { kind: "number", value: dateSerial(d, { book: { sheets: [], dateSystem } }) + fraction,
        format };
    }
    if (a.localName === "time-value") {
      const value = durationValue(a.value, charge);
      if (value !== undefined) return { kind: "number", value, format: "hh:mm:ss" };
    }
  }
  // Display text is not a cache for a formula with a non-string result type.
  const type = attr(node, "value-type", ns);
  if (attr(node, "formula") && type !== undefined && type !== "string") return undefined;
  const p = paragraphs(node, charge);
  return p !== undefined && (legacy || attr(node, "value-type", office) !== undefined) ? { kind: "string", value: p } : undefined;
}
async function formula(source: string, legacy: boolean, position: { sheet: string; row: number; column: number }, context: CapabilityContext, workbook: Workbook, onWork: () => void): Promise<string | undefined> {
  let grammar = legacy ? legacyOpenOfficeGrammar : odfGrammar;
  if (!legacy && source.startsWith("oooc:")) { grammar = legacyOpenOfficeGrammar; source = source.slice(5); }
  else if (!legacy && source.startsWith("of:")) source = source.slice(3);
  else if (!legacy && source.startsWith("msoxl:")) { grammar = { ...gnumericGrammar, leftAssociativePower: true }; source = source.slice(6); }
  if (source === "=") return undefined;
  const parsed = parseExpression(source, { maximumDepth: context.limits.formulaDepth, grammar, position, workbook, onWork, signal: context.signal,
    maximumLength: context.limits.workbookTextBytes ?? context.limits.inputBytes, maximumNodes: context.limits.workbookNodes ?? Infinity });
  if (!parsed.ok) {
    await warning(`${position.sheet}!${formatA1(position.row, position.column)} : Unable to parse '${source}'\n`, context);
    return undefined;
  }
  let relativeSheets = false;
  visitFormula(parsed.document.root, node => {
    if (node.kind === "reference" && (node.first.sheet && node.first.sheetRelative || node.last?.sheet && node.last.sheetRelative)) relativeSheets = true;
  });
  return serializeExpression(parsed.document, relativeSheets ? internalOdfGrammar : { ...gnumericGrammar, quoteSheetName: quoteNativeSheet }, false, true);
}

export function readOdfWorkbookSource(bytes: RangeSource, context: CapabilityContext): Promise<Workbook | WorkbookSource | undefined> {
  if (!context.createWorkingStorage) return Promise.resolve(undefined);
  return readOdf(bytes, context, true);
}
export function readOdf(bytes: Uint8Array | RangeSource, context: CapabilityContext): Promise<Workbook>;
export function readOdf(bytes: Uint8Array | RangeSource, context: CapabilityContext, sourceMode: true): Promise<Workbook | WorkbookSource | undefined>;
export async function readOdf(bytes: Uint8Array | RangeSource, context: CapabilityContext, sourceMode = false): Promise<Workbook | WorkbookSource | undefined> {
  let close: (() => Promise<void>) | undefined;
  let xmlStorage: ReturnType<typeof createOdfXmlStorage> | undefined;
  let readFailure: { error: unknown } | undefined;
  let result: Workbook | WorkbookSource | undefined;
  try {
    result = await (async () => {
    const pkg = await openPackage(bytes, context);
    close = pkg.close;
    const version = await pkg.version(true);
    if (version === undefined) invalid("Unknown mimetype for openoffice file.");
    const legacy: boolean = version;
    const wrapped = await pkg.entries.has("encrypted-package");
    if (!wrapped && !await pkg.entries.has("content.xml")) invalid("No stream named content.xml found.");
    let manifest = await pkg.entries.has("META-INF/manifest.xml") ? await pkg.document("META-INF/manifest.xml") : undefined;
    if (wrapped && !manifest) invalid("missing encrypted package manifest");
    if (manifest) {
      if (manifest.localName !== "manifest" || ![urn + "manifest:1.0", "http://openoffice.org/2001/manifest"].includes(manifest.namespace)) invalid("invalid manifest");
      if (wrapped || manifest.children.some(entry => entry.children.some(child => child.localName === "encryption-data"))) await pkg.decrypt(manifest);
    }
    if (wrapped) {
      if (!await pkg.entries.has("content.xml")) invalid("No stream named content.xml found.");
      manifest = await pkg.entries.has("META-INF/manifest.xml") ? await pkg.document("META-INF/manifest.xml") : undefined;
      if (manifest && (manifest.localName !== "manifest" || manifest.namespace !== urn + "manifest:1.0"
        || manifest.children.some(entry => entry.children.some(child => child.localName === "encryption-data")))) invalid("invalid inner package manifest");
    }
    if (context.createWorkingStorage) xmlStorage = createOdfXmlStorage(context, table);
    const raw = await pkg.document("content.xml", xmlStorage?.streamElements);
    const childNodes = (node: XmlElement) => xmlStorage ? xmlStorage.children(node) : node.children;
    // Formula preparation still requires the complete workbook. Select that
    // path before recognition, reusing this package/password and emitting each
    // diagnostic only once.
    async function requiresWorkbook(node: XmlElement): Promise<boolean> {
      pkg.charge();
      if (node.attributes.some(attribute => attribute.localName === "formula") || ["named-expression", "named-range"].includes(node.localName)) return true;
      for await (const child of childNodes(node)) if (await requiresWorkbook(child)) return true;
      return false;
    }
    if (sourceMode && await requiresWorkbook(raw)) sourceMode = false;
    const stored = sourceMode ? createOdfSource(context) : undefined;
    const preparseRoot = await recognize(raw, legacy ? "ooo1_content_dtd" : "opendoc_content_dtd", context, pkg.charge, xmlStorage);
    const styleRoots = [preparseRoot];
    if (await pkg.entries.has("styles.xml")) styleRoots.unshift(await recognize(await pkg.document("styles.xml"), "styles_dtd", context, pkg.charge));
    const root = await recognize(raw, legacy ? "ooo1_content_dtd" : "opendoc_content_dtd", context, pkg.charge, xmlStorage);
    const body = children(root, "body", office)[0], spreadsheet = legacy ? body : children(body, "spreadsheet", office)[0];
    if (!spreadsheet) invalid("missing spreadsheet body");
    if (children(spreadsheet, "data-pilot-tables").some(node => children(node, "data-pilot-table").length))
      await warning("Unsupported OpenDocument pivot definitions cannot be preserved during editable conversion", context, "odf-pivot-loss");
    const calculation = children(spreadsheet, "calculation-settings")[0];
    const dateSystem = attr(children(calculation, "null-date")[0], "date-value")?.startsWith("1904") ? "1904" : "1900";
    const unsupportedRecords: UnsupportedRecord[] = [];
    const textPositionLosses = new Set<string>();
    const styles = readOdfStyles(styleRoots, pkg.charge, textPositionLosses);
    const readText = createOdfTextReader(styleRoots, pkg.charge, textPositionLosses);
    for (const r of styleRoots) for (const node of r.children) if (["styles", "automatic-styles", "master-styles", "font-face-decls", "font-decls"].includes(node.localName))
      unsupportedRecords.push(record(node, { packagePart: r === preparseRoot ? "content.xml" : "styles.xml" }));
    if (manifest) unsupportedRecords.push(record(manifest));
    for (const name of ["meta.xml", "settings.xml"]) if (await pkg.entries.has(name)) unsupportedRecords.push(record(await pkg.document(name)));
    const sheetViews = readOdfViews(odfObject(unsupportedRecords.find(record => record.kind === "document-settings")?.data)?.xml, pkg.charge);
    const resources = new Set<string>();
    async function embedded(parent: XmlElement, base = "") {
      for await (const node of childNodes(parent)) {
        pkg.charge();
        if (namespaces.OO_NS_DRAW!.includes(node.namespace) && ["image", "fill-image", "object", "object-ole"].includes(node.localName)) {
          const href = attr(node, "href", ["http://www.w3.org/1999/xlink"]);
          // Only ZIP-relative relationships are read. URI links remain passive data.
          if (href && !href.includes(":") && !href.startsWith("/") && !href.startsWith("#")) {
            let decoded: string;
            try { decoded = decodeURIComponent(href); } catch { invalid("invalid embedded resource URI"); }
            if (decoded.includes("\\") || decoded.includes(":")) invalid("invalid embedded resource path");
            const components = base.split("/").filter(Boolean);
            for (const part of decoded.split("/")) {
              if (part === "..") { if (!components.length) invalid("embedded resource escapes package"); components.pop(); }
              else if (part && part !== ".") components.push(part);
            }
            const target = components.join("/");
            const parts = node.localName === "object" ? [target + "/content.xml", target + "/styles.xml"] : [target];
            for (const path of parts) if (!resources.has(path) && await pkg.entries.has(path)) {
              resources.add(path);
              if (path.endsWith(".xml") && node.localName === "object") {
                const document = await pkg.document(path);
                unsupportedRecords.push({ source: "Gnumeric_OpenCalc:openoffice", kind: "embedded-document", disposition: "retained", data: { path, xml: data(document) } });
                await embedded(document, path.slice(0, path.lastIndexOf("/")));
              } else {
                const bytes = await pkg.read(path); pkg.retainText(bytes.length * 2); pkg.charge(bytes.length);
                let hex = "";
                for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
                unsupportedRecords.push({ source: "Gnumeric_OpenCalc:openoffice", kind: "embedded-resource", disposition: "retained", data: { path, encoding: "hex", bytes: hex } });
              }
            }
          }
        }
        await embedded(node, base);
      }
    }
    await embedded(root);
    const sheets: Sheet[] = [], names: NamedExpression[] = []; let materialized = 0, metadata = 0;
    const pending: ((book: Workbook) => Promise<void>)[] = [];
    const cellIndexes = new Map<string, Map<string, number>>(), discardedCells = new Set<Cell>();
    // OpenCalc's curr_cell survives boundaries; empty-formula error paragraphs
    // write through that pointer (oo_cell_content_end in the released reader).
    let textTarget: { cells: Cell[]; row: number; column: number } | undefined;
    const tables: XmlElement[] = [];
    for (const node of children(spreadsheet, "table")) {
      pkg.charge();
      const name = attr(node, "name") ?? "";
      const separator = name.lastIndexOf("'#");
      let source: XmlElement | undefined;
      if (name.startsWith("'") && separator > 1) for await (const child of childNodes(node)) {
        pkg.charge();
        if (child.localName === "table-source" && table.includes(child.namespace)) { source = child; break; }
      }
      // Calc names external caches 'document URI'#sheet. A table-source alone
      // also occurs on real linked worksheets, which must remain worksheets.
      if (name.startsWith("'") && separator > 1 && name.slice(separator + 2) === attr(source, "table-name") &&
        attr(source, "mode") === "copy-results-only" && attr(source, "href", ["http://www.w3.org/1999/xlink"])) {
        if (++metadata > (context.limits.workbookNodes ?? Infinity)) limit("metadata");
        unsupportedRecords.push(record(xmlStorage ? await xmlStorage.materialize(node) : node));
      } else tables.push(node);
    }
    if (tables.length > context.limits.sheets) limit("sheets");
    const declaredSheetNames = tables.map((node, index) => { pkg.charge(); return attr(node, "name") ?? `Sheet${index + 1}`; });
    const sheetNames = new Set<string>();
    for (const [index, node] of tables.entries()) {
      pkg.charge();
      const name = declaredSheetNames[index]!;
      if (sheetNames.has(name)) invalid("duplicate sheet name"); sheetNames.add(name);
      const id = name, cells: Cell[] = [], rows: AxisMetadata[] = [], columns: AxisMetadata[] = [], merges: Range[] = [], groups: FormulaGroup[] = [], records: UnsupportedRecord[] = [];
      const sourceAxes = stored ? { ordinal: index, rows: stored.axes.axis(), columns: stored.axes.axis() } : undefined;
      if (sourceAxes) stored!.sheets.set(id, sourceAxes);
      let row = 0, column = 0, maxRow = 0, maxColumn = 0;
      const rowBreaks: number[] = [];
      const conditionalMaps: { startRow: number; endRow: number; startCol: number; endCol: number; maps: readonly XmlElement[] }[] = [];
      const columnDefaults: { start: number; end: number; name: string }[] = [];
      const sheetStyle = styles.resolve(attr(node, "style-name"), "table");
      function retain(n: XmlElement, extra: Readonly<Record<string, ImportedValue>> = {}) {
        if (++metadata > (context.limits.workbookNodes ?? Infinity)) limit("metadata"); records.push(record(n, extra));
      }
      async function axes(parent: XmlElement, axis: "row" | "column", level = 0): Promise<void> {
        for await (const n of childNodes(parent)) {
          pkg.charge(); if (!table.includes(n.namespace)) continue;
          if (n.localName === `table-${axis}-group` || n.localName === `table-header-${axis}s` || n.localName === `table-${axis}s`) {
            await axes(n, axis, level + (n.localName.endsWith("-group") ? 1 : 0)); continue;
          }
          if (n.localName !== `table-${axis}`) continue;
          const count = integer(attr(n, `number-${axis}s-repeated`));
          const start = axis === "row" ? row : column, maximum = axis === "row" ? MAX_SHEET_SIZE.rows : MAX_SHEET_SIZE.columns;
          if (count > maximum - start) limit(`${axis} extent`);
          const axisStyle = styles.resolve(attr(n, "style-name"), `table-${axis}`);
          if (axis === "row" && axisStyle?.breakBefore === "page") {
            for (let offset = 0; offset < count; offset++) {
              pkg.charge();
              if (++metadata > (context.limits.workbookNodes ?? Infinity)) limit("page breaks");
              if (start + offset > 0) rowBreaks.push(start + offset);
            }
          }
          const defaultStyle = attr(n, "default-cell-style-name");
          const size = styles.axisSize(attr(n, "style-name"), axis);
          const hidden = attr(n, "visibility") !== undefined && attr(n, "visibility") !== "visible";
          if (size !== undefined || hidden || level || axisStyle) {
            if (++metadata > (context.limits.workbookNodes ?? Infinity)) limit("axis metadata");
            const record = { index: start, ...(count > 1 ? { repetitions: count } : {}),
              ...(size === undefined ? {} : { sizePoints: size }),
              ...(hidden ? { hidden } : {}), ...(level ? { outlineLevel: level } : {}), ...(axisStyle ? { style: axisStyle.style } : {}) };
            if (sourceAxes) await (axis === "row" ? sourceAxes.rows : sourceAxes.columns).add(record);
            else (axis === "row" ? rows : columns).push(record);
            if (axis === "row") maxRow = Math.max(maxRow, start + count);
            else maxColumn = Math.max(maxColumn, start + count);
          }
          if (axis === "column") {
            if (defaultStyle) columnDefaults.push({ start, end: start + count, name: defaultStyle }); column += count; continue;
          }
          let cellColumn = 0;
          for await (const c of childNodes(n)) {
            pkg.charge(); if (!table.includes(c.namespace) || !["table-cell", "covered-table-cell"].includes(c.localName)) continue;
            const repeat = integer(attr(c, "number-columns-repeated"));
            if (repeat > MAX_SHEET_SIZE.columns - cellColumn) limit("column extent");
            const source = attr(c, "formula");
            let value = typedValue(c, legacy, dateSystem, pkg.charge);
            // Explicit covered styles use the same compact records as ordinary blanks.
            if (c.localName === "covered-table-cell" && !value && !source && attr(c, "style-name") === undefined) { cellColumn += repeat; continue; }
            // Keep source until all sheets and label declarations are available.
            let expression = source && !["=", "of:=", "oooc:="].includes(source) ? source : undefined;
            const errorFlag = c.attributes.findIndex(a => a.localName === "error-value" && namespaces.OO_GNUM_NS_EXT!.includes(a.namespace));
            const formulaAttribute = c.attributes.findIndex(a => a.localName === "formula" && table.includes(a.namespace));
            if (expression && errorFlag >= 0 && errorFlag < formulaAttribute) {
              const msoxl = expression.startsWith("msoxl:");
              const parsed = parseExpression(msoxl ? expression.slice(6) : expression, { maximumDepth: context.limits.formulaDepth, grammar: msoxl ? gnumericGrammar : legacy ? legacyOpenOfficeGrammar : odfGrammar, position: { sheet: id, row, column: cellColumn }, signal: context.signal,
                maximumLength: context.limits.workbookTextBytes ?? context.limits.inputBytes, maximumNodes: context.limits.workbookNodes ?? Infinity });
              if (parsed.ok && parsed.document.root.kind === "literal" && parsed.document.root.value.kind === "error") {
                value = parsed.document.root.value; expression = undefined;
              }
            }
            const errorFormula = source === "=" || source === "of:=" || source === "oooc:=";
            const hasScalar = c.attributes.some(a => (legacy ? table : office).includes(a.namespace) &&
              ["value", "boolean-value", "string-value", "date-value", "time-value"].includes(a.localName));
            if (errorFormula) {
              const error: CellValue = { kind: "error", value: paragraphs(c, pkg.charge) ?? "#VALUE!" };
              if (textTarget) {
                const at = textTarget.cells.findIndex(cell => cell.row === textTarget!.row && cell.column === textTarget!.column);
                if (at >= 0) textTarget.cells[at] = { ...textTarget.cells[at]!, value: error };
                if (!hasScalar) value = undefined;
              } else { value = error; textTarget = { cells, row, column: cellColumn }; }
            } else if (!expression && !hasScalar && value?.kind === "string") textTarget = { cells, row, column: cellColumn };
            const styleName = attr(c, "style-name") ?? defaultStyle ?? columnDefaults.find(d => cellColumn >= d.start && cellColumn < d.end)?.name;
            const cellStyle = styles.resolve(styleName) ?? styles.defaultCell;
            const explicitStyle = attr(c, "style-name") ?? defaultStyle;
            const boundaries = [cellColumn, cellColumn + repeat];
            if (explicitStyle === undefined) for (const column of columnDefaults) {
              pkg.charge();
              for (const edge of [column.start, column.end]) if (edge > cellColumn && edge < cellColumn + repeat) boundaries.push(edge);
            }
            const edges = [...new Set(boundaries)].sort((a, b) => a - b);
            for (let i = 0; i < edges.length - 1; i++) {
              const startCol = edges[i]!;
              const resolved = styles.resolve(explicitStyle ?? columnDefaults.find(d => startCol >= d.start && startCol < d.end)?.name) ?? styles.defaultCell;
              if (resolved?.maps?.length) {
                pkg.charge();
                if (++metadata > (context.limits.workbookNodes ?? Infinity)) limit("conditional maps");
                conditionalMaps.push({ startRow: row, endRow: row + count - 1, startCol, endCol: edges[i + 1]! - 1, maps: resolved.maps });
              }
            }
            const width = attr(c, "columns-spanned-fake", namespaces.OO_GNUM_NS_EXT) === "true" ? 1 : integer(attr(c, "number-columns-spanned")), height = integer(attr(c, "number-rows-spanned"));
            if (width > MAX_SHEET_SIZE.columns - cellColumn || height > MAX_SHEET_SIZE.rows - row) limit("merge extent");
            if (width > 1 || height > 1) { merges.push({ startRow: row, startColumn: cellColumn, endRow: row + height - 1, endColumn: cellColumn + width - 1 }); maxRow = Math.max(maxRow, row + height); maxColumn = Math.max(maxColumn, cellColumn + width); }
            const arrayWidth = integer(attr(c, "number-matrix-columns-spanned"), 0), arrayHeight = integer(attr(c, "number-matrix-rows-spanned"), 0);
            const validation = attr(c, "content-validation-name");
            const rich = value?.kind === "string" ? readText(c) : undefined;
            const richText = value?.kind === "string" && rich?.value === value.value ? rich.richText : undefined;
            for (const child of c.children) if (child.namespace !== text[0] && child.namespace !== text[1] || child.localName !== "p") {
              const annotation = child.localName === "annotation" && namespaces.OO_NS_OFFICE!.includes(child.namespace)
                ? readOdfAnnotation(child, readText) : undefined;
              retain(child, { row, column: cellColumn, ...(annotation ? { sourceComment: JSON.stringify([
                annotation.Author ?? null, annotation.Text, annotation.TextFormat ?? null]) } : {}) });
            }
            const sourceParagraphs = children(c, "p", text);
            if (sourceParagraphs.some(p => p.children.length || p.attributes.some(a => a.namespace !== "http://www.w3.org/2000/xmlns/")))
              for (const paragraph of sourceParagraphs) retain(paragraph, {
                row, column: cellColumn, rows: count, columns: repeat, sourceText: rich?.value ?? paragraphs(c, pkg.charge) ?? "",
                sourceRichText: (richText ?? []).map(run => ({ start: run.start, end: run.end, attributes: run.attributes })) });
            if (validation) retain(c, { row, column: cellColumn, rows: count, columns: repeat, validation });
            if (value || expression) {
              const total = count * repeat;
              if (!Number.isSafeInteger(total) || total > context.limits.cells - materialized) limit("cells");
              materialized += total;
              for (let r = 0; r < count; r++) for (let col = 0; col < repeat; col++) {
                pkg.charge(); const first = r === 0 && col === 0;
                if ((r * repeat + col) > 0 && (r * repeat + col) % 1024 === 0) { await new Promise<void>(resolve => setTimeout(resolve, 0)); pkg.charge(); }
                const repeatedStyleName = attr(c, "style-name") ?? defaultStyle ?? columnDefaults.find(d => cellColumn + col >= d.start && cellColumn + col < d.end)?.name;
                const repeatedStyle = col === 0 ? cellStyle : styles.resolve(repeatedStyleName) ?? styles.defaultCell;
                const hyperlinkStyle = odfHyperlinkStyle(c, repeatedStyle?.style.gnumeric, pkg.charge, declaredSheetNames);
                const cell: Cell = { row: row + r, column: cellColumn + col, value: value ?? { kind: "blank" },
                  ...(first && expression ? { formula: expression, formulaDirty: true,
                    ...(value === undefined ? {} : { cachedResult: value }) } : {}),
                  ...(richText?.length ? { richText } : {}),
                  ...(repeatedStyle?.format ? { format: repeatedStyle.format } : {}), ...(repeatedStyle || hyperlinkStyle ? { style: { ...repeatedStyle?.style, ...(hyperlinkStyle ? { gnumeric: hyperlinkStyle } : {}) } } : {}) };
                if (stored) await stored.cells.append(index, cell); else cells.push(cell);
              }
              maxRow = Math.max(maxRow, row + count); maxColumn = Math.max(maxColumn, cellColumn + repeat);
            } else {
              // Repeated blanks can cross column-default style boundaries. Keep
              // those runs compact, just as for repeated rows, without losing
              // the styles on columns after the first one.
              for (let i = 0; i < edges.length - 1; i++) {
                pkg.charge();
                const column = edges[i]!;
                const name = explicitStyle ?? columnDefaults.find(d => column >= d.start && column < d.end)?.name;
                const resolved = styles.resolve(name) ?? styles.defaultCell;
                if (resolved) retain(c, { row, column, rows: count, columns: edges[i + 1]! - column, styleName: name ?? "", style: resolved.style, ...(resolved.format !== undefined ? { format: resolved.format } : {}) });
              }
            }
            if (expression) {
              const position = { sheet: id, row, column: cellColumn };
              pending.push(async book => {
                pkg.charge();
                const bound = await formula(expression, legacy, position, context, book, pkg.charge);
                const positions = cellIndexes.get(id)!, index = positions.get(`${position.row}:${position.column}`)!;
                if (bound) {
                  let group: string | undefined;
                  if (arrayWidth || arrayHeight) {
                    const w = arrayWidth || 1, h = arrayHeight || 1;
                    if (!arrayWidth || !arrayHeight) await warning(`${id}!${formatA1(position.row, position.column)} : Invalid array expression does not specify number of ${!arrayWidth ? "columns" : "rows"}.\n`, context);
                    if (w > MAX_SHEET_SIZE.columns - position.column || h > MAX_SHEET_SIZE.rows - position.row) limit("array extent");
                    group = `array-${position.row}-${position.column}`;
                    groups.push({ id: group, kind: "array", expression: bound, range: {
                      startRow: position.row, startColumn: position.column, endRow: position.row + h - 1, endColumn: position.column + w - 1 } });
                  }
                  cells[index] = { ...cells[index]!, formula: bound, ...(group ? { formulaGroup: group } : {}) };
                } else {
                  if (++metadata > (context.limits.workbookNodes ?? Infinity)) limit("metadata");
                  records.push({ source: "Gnumeric_OpenCalc:openoffice", kind: "unparsed-formula", disposition: "retained",
                    data: { row: position.row, column: position.column, formula: source!, rows: count, columns: repeat } });
                  if (value !== undefined) {
                    const { formula: ignoredFormula, formulaDirty: ignoredDirty, cachedResult: ignoredCache, ...scalar } = cells[index]!;
                    cells[index] = scalar;
                  } else {
                    for (let r = 0; r < count; r++) for (let col = 0; col < repeat; col++) {
                      pkg.charge(); const at = positions.get(`${position.row + r}:${position.column + col}`)!;
                      discardedCells.add(cells[at]!); materialized--;
                    }
                    if (cellStyle) retain(c, { row: position.row, column: position.column, rows: count, columns: repeat, styleName: styleName ?? "" });
                  }
                }
              });
            }
            cellColumn += repeat;
          }
          row += count;
        }
      }
      await axes(node, "column"); await axes(node, "row");
      const translatedMetadata = [...await odfSheetMetadata(node, pkg.charge, styleRoots, declaredSheetNames, readText, childNodes,
        await odfConditionalRegions(node, name, styles.resolve, context, pkg.charge, childNodes, conditionalMaps), rowBreaks), ...odfDatabaseRanges(spreadsheet, name, pkg.charge)];
      if (translatedMetadata.length > (context.limits.workbookNodes ?? Infinity) - metadata) limit("metadata");
      metadata += translatedMetadata.length; records.push(...translatedMetadata);
      for await (const n of childNodes(node)) if (!["table-column", "table-row", "table-column-group", "table-row-group", "table-header-rows", "table-header-columns", "table-columns", "table-rows", "named-expressions"].includes(n.localName)) retain(n);
      const printRanges = attr(node, "print-ranges");
      if (printRanges?.trim()) {
        const addresses = odfRangeAddresses(printRanges, pkg.charge), areas: string[] = [];
        if (!addresses.length) invalid("invalid print range");
        for (const address of addresses) {
          if (++metadata > (context.limits.workbookNodes ?? Infinity)) limit("metadata");
          const parsed = parseExpression("=[" + address + "]", { grammar: odfGrammar, position: { sheet: id, row: 0, column: 0 },
            signal: context.signal, onWork: pkg.charge, maximumDepth: context.limits.formulaDepth,
            maximumLength: context.limits.workbookTextBytes ?? context.limits.inputBytes, maximumNodes: context.limits.workbookNodes ?? Infinity });
          if (!parsed.ok || parsed.document.root.kind !== "reference") invalid("invalid print range");
          const first = parsed.document.root.first, last = parsed.document.root.last ?? first;
          if (first.workbook !== undefined || last.workbook !== undefined ||
            foldSheetName(first.sheet ?? name) !== foldSheetName(name) || foldSheetName(last.sheet ?? first.sheet ?? name) !== foldSheetName(name) ||
            !first.row || !first.column || !last.row || !last.column) invalid("invalid print range");
          for (const endpoint of [first, last]) {
            const row = endpoint.row!.value, column = endpoint.column!.value;
            if (!Number.isSafeInteger(row) || !Number.isSafeInteger(column) || row < 0 || column < 0 ||
              row >= MAX_SHEET_SIZE.rows || column >= MAX_SHEET_SIZE.columns) invalid("invalid print range");
            maxRow = Math.max(maxRow, row + 1); maxColumn = Math.max(maxColumn, column + 1);
          }
          areas.push(quoteNativeSheet(name) + "!" + formatA1(first.row.value, first.column.value) + ":" + formatA1(last.row.value, last.column.value));
        }
        names.push({ name: "Print_Area", sheet: id, expression: areas.join(","), position: { sheet: id, row: 0, column: 0 } });
        retain(xmlStorage ? await xmlStorage.materialize(node) : node, { printRanges });
      }
      const sheetProperties = odfChildren(sheetStyle?.style.odf).find(n => odfObject(n)?.name === "table-properties" && odfObject(n)?.namespace === odfNamespaces.style), sheetAttributes = odfAttributes(sheetProperties, odfNamespaces.gnm);
      const viewAttributes: Record<string,string> = { RTL_Layout: odfAttributes(sheetProperties, odfNamespaces.style)["writing-mode"] === "rl-tb" ? "1" : "0" };
      for (const [source,target,invert] of [["display-formulas", "DisplayFormulas",false], ["display-col-header","HideColHeader",true], ["display-row-header","HideRowHeader",true]] as const) {
        if (sheetAttributes[source] !== undefined) viewAttributes[target] = (sheetAttributes[source] === "true") !== invert ? "1" : "0";
      }
      function extent(value: number, minimum: number, maximum: number) { let size = minimum; while (size < value && size < maximum) size *= 2; return Math.min(size, maximum); }
      sheets.push({ id, name, cells: cells.sort((a, b) => a.row - b.row || a.column - b.column),
        // Sparse ODS serialization does not shrink Calc's reference domain.
        size: { rows: extent(maxRow, 1048576, MAX_SHEET_SIZE.rows),
          columns: extent(maxColumn, 16384, MAX_SHEET_SIZE.columns) },
        ...(sheetStyle?.display === "false" ? { visibility: "hidden" } : {}), rows, columns, merges, formulaGroups: groups, unsupportedRecords: records });
      const print = attr(node, "print");
      if (sheetStyle || print !== undefined) sheets[sheets.length - 1] = { ...sheets[sheets.length - 1]!, view: {
        ...(sheetStyle ? { odf: sheetStyle.style.odf ?? null, gnumeric: viewAttributes } : {}),
        ...(print !== undefined ? { odfPrint: print } : {}) } };
      const settings = sheetViews.get(name);
      if (settings) {
        const sheet = sheets[sheets.length - 1]!;
        sheets[sheets.length - 1] = { ...sheet, view: { ...sheet.view, ...settings.view,
          gnumeric: { ...odfObject(sheet.view?.gnumeric), ...odfObject(settings.view?.gnumeric) } },
          unsupportedRecords: [...records, ...(settings.unsupportedRecords ?? [])] };
      }
    }
    async function readNames(parent: XmlElement, sheet?: string) {
      for await (const container of childNodes(parent)) if (container.localName === "named-expressions" && table.includes(container.namespace)) for (const n of container.children) {
        pkg.charge(); const name = attr(n, "name"); if (!name) continue;
        const source = attr(n, "expression") ?? (attr(n, "cell-range-address") ? "=[" + attr(n, "cell-range-address") + "]" : undefined);
        if (!source) continue;
        const initialSheet = sheet ?? sheets[0]?.id ?? (tables[0] ? attr(tables[0], "name") : undefined) ?? "Sheet1";
        const base = attr(n, "base-cell-address");
        const parsedBase = base ? parseExpression("=[" + base + "]", { maximumDepth: context.limits.formulaDepth, grammar: odfGrammar,
          position: { sheet: initialSheet, row: 0, column: 0 }, signal: context.signal,
          maximumLength: context.limits.workbookTextBytes ?? context.limits.inputBytes,
          maximumNodes: context.limits.workbookNodes ?? Infinity }) : undefined;
        const endpoint = parsedBase?.ok && parsedBase.document.root.kind === "reference" && !parsedBase.document.root.last
          ? parsedBase.document.root.first : undefined;
        const baseName = endpoint?.sheet;
        if (baseName !== undefined) pkg.charge(baseName.length);
        const baseKey = baseName === undefined ? undefined : foldSheetName(baseName);
        const baseSheet = baseKey === undefined ? initialSheet : sheets.find(candidate => {
          pkg.charge(1 + candidate.name.length);
          return foldSheetName(candidate.name) === baseKey;
        })?.id ?? baseName!;
        const position = { sheet: baseSheet, row: endpoint?.row?.value ?? 0, column: endpoint?.column?.value ?? 0 };
        const expression = await formula(source, legacy, position, context, book, pkg.charge);
        if (expression) names.push({ name, expression, ...(sheet ? { sheet } : {}), position });
      }
    }
    for (const n of spreadsheet.children) if (!["table", "named-expressions", "calculation-settings", "label-ranges"].includes(n.localName)) unsupportedRecords.push(record(n));
    // Remember ODF defaults even when the source omits calculation-settings.
    unsupportedRecords.push(calculation ? record(calculation) : {
      source: "Gnumeric_OpenCalc:openoffice", kind: "calculation-settings", disposition: "retained", data: {}
    });
    if (!sheets.length) invalid("no sheets");
    const iteration = children(calculation, "iteration")[0];
    const iterationMaximum = Number(attr(iteration, "steps") ?? "100");
    if (!Number.isSafeInteger(iterationMaximum) || iterationMaximum < 0) invalid("invalid iteration count");
    const lookup = attr(calculation, "automatic-find-labels");
    if (lookup !== undefined && !["true", "false"].includes(lookup)) invalid("invalid automatic label lookup setting");
    const precision = attr(calculation, "precision-as-shown");
    if (precision !== undefined && !["true", "false", "1", "0"].includes(precision)) invalid("invalid precision as shown setting");
    const defaultStyle = (styles.resolve("Default") ?? styles.defaultCell)?.style.gnumeric;
    const book: Workbook = { sheets: readOdfLabelRanges(spreadsheet, sheets, context, pkg.charge), names, dateSystem,
      ...(defaultStyle ? { view: { defaultStyle } } : {}),
      fullPrecision: precision !== "true" && precision !== "1",
      automaticLabelLookup: lookup !== "false", calculationMode: "automatic", unsupportedRecords,
      iteration: { enabled: attr(iteration, "status") === "enable", maximum: iterationMaximum,
        tolerance: Number(attr(iteration, "maximum-difference") ?? "0.001") } };
    for (const position of textPositionLosses) await warning(
      `Unsupported OpenDocument text-position "${position}": exact baseline offset and glyph scaling cannot be represented`, context, "odf-text-position-loss");
    if (stored) return stored.workbook(book);
    for (const sheet of book.sheets) cellIndexes.set(sheet.id, new Map(sheet.cells.map((cell, index) => {
      pkg.charge(); return [`${cell.row}:${cell.column}`, index];
    })));
    for (const [index, bind] of pending.entries()) {
      if (index % 128 === 0) { await new Promise<void>(resolve => setTimeout(resolve, 0)); pkg.charge(); }
      await bind(book);
    }
    for (const [index, node] of tables.entries()) await readNames(node, sheets[index]!.id);
    await readNames(spreadsheet);
    const finalized: Sheet[] = [];
    for (const sheet of book.sheets) {
      const cells: Cell[] = [], groups = sheet.formulaGroups ?? [];
      for (const [index, cell] of sheet.cells.entries()) {
        if (index > 0 && index % 1024 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
        pkg.charge(); if (!discardedCells.has(cell)) cells.push(cell);
      }
      if (groups.length) {
        const positions = new Map(cells.map((c, i) => [`${c.row}:${c.column}`, i]));
        for (const g of groups) {
          const area = (g.range.endRow - g.range.startRow + 1) * (g.range.endColumn - g.range.startColumn + 1);
          pkg.charge(area);
          let tick = 0;
          for (let r = g.range.startRow; r <= g.range.endRow; r++) for (let col = g.range.startColumn; col <= g.range.endColumn; col++) {
            if (++tick % 1024 === 0) { await new Promise<void>(resolve => setTimeout(resolve, 0)); pkg.charge(); }
            const key = `${r}:${col}`, index = positions.get(key);
            if (index === undefined) {
              if (materialized >= context.limits.cells) limit("cells"); materialized++;
              positions.set(key, cells.length); cells.push({ row: r, column: col, value: { kind: "blank" }, formulaGroup: g.id });
            } else {
              const cell = cells[index]!;
              cells[index] = { ...cell, formulaGroup: g.id,
                ...(cell.value.kind === "blank" ? {} : { cachedResult: cell.value }) };
            }
          }
        }
      }
      let rows = sheet.size!.rows, columns = sheet.size!.columns;
      for (const group of groups) {
        while (rows <= group.range.endRow) rows = Math.min(rows * 2, MAX_SHEET_SIZE.rows);
        while (columns <= group.range.endColumn) columns = Math.min(columns * 2, MAX_SHEET_SIZE.columns);
      }
      finalized.push({ ...sheet, cells: cells.sort((a, b) => a.row - b.row || a.column - b.column), size: { rows, columns } });
    }
    return { ...book, sheets: finalized };
    })();
  } catch (error) {
    try { failure(error, context); } catch (error) { readFailure = { error }; }
  }
  const errors: unknown[] = [];
  try { await xmlStorage?.close(); } catch (error) { errors.push(error); }
  try { await close?.(); } catch (error) { errors.push(error); }
  if (errors.length) {
    if (readFailure) throw new AggregateError([readFailure.error, ...errors], "ODF read and cleanup failed");
    if (errors.length === 1) throw errors[0];
    throw new AggregateError(errors, "ODF cleanup failed");
  }
  if (readFailure) throw readFailure.error;
  return result;
}

interface OdfStyle { readonly textPosition?: string; readonly maps?: readonly XmlElement[]; readonly breakBefore?: string; readonly format?: string; readonly style: Readonly<Record<string, ImportedValue>>; readonly display?: string; }
export function readOdfStyles(roots: readonly XmlElement[], charge: (n?: number) => void, textPositionLosses?: Set<string>) {
  const fonts = readOdfFontFaces(roots, charge);
  const definitions = readOdfStyleDefinitions(roots, charge);
  const { nodes, defaultNode, resolveFormat } = definitions;
  function generalPrecision(node: XmlElement | undefined) {
    const precision = attr(children(node, "table-cell-properties", style)[0], "decimal-places", style);
    if (precision === undefined) return {};
    const digits = integer(precision, 0);
    charge(digits + 1);
    return { odfDecimalPlaces: digits };
  }
  const defaultFormat = resolveFormat(attr(defaultNode, "data-style-name", style) ?? "");
  function textPosition(node: XmlElement | undefined): string | undefined {
    return node?.children.map(p => attr(p, "text-position", style)).find(value => value !== undefined);
  }
  const defaultPosition = textPosition(defaultNode);
  const defaultCell: OdfStyle | undefined = defaultNode ? { ...(defaultPosition === undefined ? {} : { textPosition: defaultPosition }), style: { odf: data(defaultNode), gnumeric: odfCellStyle(defaultNode, undefined, charge, fonts), ...generalPrecision(defaultNode) }, ...(defaultFormat !== undefined ? { format: defaultFormat } : {}) } : undefined;
  const cache = new Map<string, OdfStyle>();
  function resolveStyle(name: string | undefined, family: string, ancestors = new Set<string>()): OdfStyle | undefined {
    if (!name) return undefined;
    const node = definitions.resolve(name, family); if (!node) return undefined;
    const key = family + ":" + attr(node, "name", style), cached = cache.get(key); if (cached) return cached;
    charge();
    if (ancestors.has(key)) invalid("cyclic style inheritance");
    const next = new Set(ancestors); next.add(key);
    const parent = resolveStyle(attr(node, "parent-style-name", style), family, next) ?? (family === "table-cell" ? defaultCell : undefined);
    const format = resolveFormat(attr(node, "data-style-name", style) ?? "") ?? parent?.format;
    const display = node.children.map(n => attr(n, "display", table)).find(v => v !== undefined) ?? parent?.display;
    const rowProperties = node.children.find(n => style.includes(n.namespace) && ["properties", "table-row-properties"].includes(n.localName));
    const breakBefore = family === "table-row" ? attr(rowProperties, "break-before", [urn + "xsl-fo-compatible:1.0", "http://www.w3.org/1999/XSL/Format"]) ?? parent?.breakBefore : undefined;
    const maps = children(node, "map", style);
    const position = textPosition(node) ?? parent?.textPosition;
    const result = { ...(position === undefined ? {} : { textPosition: position }), maps: maps.length ? maps : parent?.maps ?? [], ...(breakBefore ? { breakBefore } : {}), ...(format ? { format } : {}), style: { ...parent?.style, odf: data(node), gnumeric: odfCellStyle(node, parent?.style.gnumeric, charge, fonts), ...generalPrecision(node) }, ...(display ? { display } : {}) };
    cache.set(key, result); return result;
  }
  function axisSize(name: string | undefined, axis: "row" | "column"): number | undefined {
    const family = `table-${axis}`;
    let node = name ? nodes.get(family + ":" + name) : undefined; const seen = new Set<XmlElement>();
    while (node) {
      charge(); if (seen.has(node)) invalid("cyclic axis style inheritance"); seen.add(node);
      const property = node.children.find(n => style.includes(n.namespace) && ["properties", `table-${axis}-properties`].includes(n.localName));
      const source = attr(property, axis === "row" ? "row-height" : "column-width", style);
      if (source) {
        const units: Readonly<Record<string, number>> = { cm: 72 / 2.54, mm: 72 / 25.4, in: 72, pt: 1, pc: 12 };
        const unit = source.slice(-2), value = Number(source.slice(0, -2)), factor = units[unit];
        if (factor && Number.isFinite(value) && value >= 0) return value * factor;
      }
      const parent = attr(node, "parent-style-name", style); node = parent ? nodes.get(family + ":" + parent) : undefined;
    }
    return undefined;
  }
  return { resolve(name: string | undefined, family = "table-cell") {
    const result = resolveStyle(name, family);
    readOdfScriptPosition(result?.textPosition ?? (family === "table-cell" ? defaultPosition : undefined), charge, textPositionLosses);
    return result;
  }, axisSize, resolveFormat, defaultCell };
}

/** Released savers share OpenFormula conventions, but only odf emits extensions. */
/** XML durations require decimal components, including subnormal seconds. */
function durationComponent(value: number): string {
  const source = String(value), exponentAt = source.indexOf("e");
  if (exponentAt < 0) return source;
  const coefficient = source.slice(0, exponentAt), dot = coefficient.indexOf(".");
  const digits = coefficient.replace(".", "");
  const point = (dot < 0 ? coefficient.length : dot) + Number(source.slice(exponentAt + 1));
  if (point <= 0) return "0." + "0".repeat(-point) + digits;
  if (point >= digits.length) return digits + "0".repeat(point - digits.length);
  return digits.slice(0, point) + "." + digits.slice(point);
}

async function collectOdfArchive(source: AsyncIterable<Uint8Array>): Promise<Uint8Array> {
  const chunks: Uint8Array[] = []; let length = 0;
  try {
    for await (const bytes of source) { chunks.push(bytes.slice()); length += bytes.length; }
    const result = new Uint8Array(length); let offset = 0;
    for (const bytes of chunks) { result.set(bytes, offset); offset += bytes.length; }
    return result;
  } finally { for (const bytes of chunks) bytes.fill(0); }
}

export function createOdfWriter(profile: "strict" | "extended") {
  const stream = createOdfStreamWriter(profile);
  return (book: Workbook, options: readonly string[], context: CapabilityContext): Promise<Uint8Array> =>
    collectOdfArchive(stream(book, options, context));
}

export function createOdfStreamWriter(profile: "strict" | "extended") {
  return async function* (input: Workbook | WorkbookSource, options: readonly string[], context: CapabilityContext): AsyncGenerator<Uint8Array> {
    let storage: import("@poe-code/spreadsheet-engine/contracts").WorkingStorage | undefined;
    let axes: ReturnType<typeof createAxisStorage> | undefined;
    const metadataTapes: ReturnType<typeof createOdfXmlTape>[] = [];
    let cellStyles: Awaited<ReturnType<typeof createOdfStyles>> | undefined;
    let closed = false, closing: Promise<void> | undefined, failure: { error: unknown } | undefined;
    const bufferedTables: Uint8Array[] = [], tableBuffer = new Uint8Array(16384);
    const close = () => {
      closed = true;
      return closing ??= Promise.resolve().then(async () => { await axes?.close(); await storage?.close(); });
    };
    context.own(close);
    try {
    context.signal.throwIfAborted();
    let encryptionProfile: OdfEncryptionProfile | undefined;
    for (const text of options) for (const [key, value] of exportOptionPairs(text)) if (key === "encryption") {
      encryptionProfile = odfEncryptionProfiles.get(value);
      if (encryptionProfile === undefined) throw new SsconvertError("invalid-request", "Invalid OpenDocument encryption profile");
    }
    const wrapped = encryptionProfile?.cipher === "aes-gcm";
    const extended = profile === "extended", xml = createOdfXml(context, extended), e = xml.element;
    const source = "metadata" in input ? await ownWorkbookSource(input, context.limits, () => context.signal.throwIfAborted(), context.createWorkingStorage?.bind(context)) : undefined;
    const preparedLabels = prepareOdfFormulaLabels(source?.metadata ?? input as Workbook, context, xml.charge);
    let book = preparedLabels.book;
    if (book.sheets.some(sheet => !Object.isFrozen(sheet.cells))) {
      let captured = 0;
      book = { ...book, sheets: book.sheets.map(sheet => {
        if (Object.isFrozen(sheet.cells)) {
          captured += sheet.cells.length;
          if (captured > context.limits.cells) limit("cells");
          return sheet;
        }
        // Low-level mutable SDK input retains references before style storage
        // can yield to the caller; admitted engine arrays need no extra copy.
        const cells: Cell[] = [];
        for (const cell of sheet.cells) {
          if (++captured > context.limits.cells) limit("cells");
          cells.push(cell);
        }
        return { ...sheet, cells: Object.freeze(cells) };
      }) };
    }
    const zip = createZipCodec(), zipLimits = { ...bounds(context), maxArchiveBytes: context.limits.outputBytes,
      maxEntryBytes: context.limits.outputBytes, maxTotalBytes: context.limits.outputBytes };
    if (closed) throw new SsconvertError("invalid-request", "ODF writer is closed");
    storage = context.createWorkingStorage?.();
    if (closed) throw new SsconvertError("invalid-request", "ODF writer is closed");
    axes = createAxisStorage(storage, context.signal);
    let stagedContentBytes = 0;
    function admitContentBytes(bytes: number) {
      if (bytes > context.limits.outputBytes - stagedContentBytes) limit("output bytes");
      stagedContentBytes += bytes;
    }
    cellStyles = await createOdfStyles(xml, extended, book, context, storage, admitContentBytes);
    const sourceCounts = source ? new Map<string, number>() : undefined;
    let suppliedCellCount = 0;
    if (source) for (const sheet of book.sheets) {
      let count = 0;
      for await (const cell of source.cells(sheet.id)) {
        if (++suppliedCellCount > context.limits.cells) limit("cells");
        await cellStyles.reserve(cell); count++;
      }
      sourceCounts!.set(sheet.id, count);
    }
    let count = 0;
    if (!book.sheets.length || book.sheets.length > context.limits.sheets) limit("sheets");
    const sheetNames = book.sheets.map(sheet => { xml.charge(sheet.name.length); return sheet.name; });
    function coordinate(value: number, maximum: number) {
      xml.charge(); if (!Number.isSafeInteger(value) || value < 0 || value >= maximum)
        throw new SsconvertError("invalid-request", "Invalid OpenDocument cell coordinate");
    }
    function range(r: Range) {
      coordinate(r.startRow, MAX_SHEET_SIZE.rows); coordinate(r.endRow, MAX_SHEET_SIZE.rows);
      coordinate(r.startColumn, MAX_SHEET_SIZE.columns); coordinate(r.endColumn, MAX_SHEET_SIZE.columns);
      if (r.startRow > r.endRow || r.startColumn > r.endColumn) throw new SsconvertError("invalid-request", "Invalid OpenDocument range");
    }
    function expression(source: string, sheet: Sheet, row: number, column: number) {
      xml.charge(source.length);
      const captured = preparedLabels.documents.get(JSON.stringify([sheet.id, row, column, source]));
      const parsed = captured ? { ok: true as const, document: captured } : parseExpression(source, { maximumDepth: context.limits.formulaDepth, position: { sheet: sheet.id, row, column }, workbook: book,
        signal: context.signal, onWork: xml.charge, maximumLength: context.limits.workbookTextBytes ?? context.limits.outputBytes,
        maximumNodes: context.limits.workbookNodes ?? Infinity });
      if (!parsed.ok) throw new SsconvertError("unsupported-feature", "Unsupported ssconvert feature: invalid OpenDocument formula");
      const aliases: Record<string,string> = { ...odfGrammar.functionExportAliases, ...odfWriterFunctionNames };
      // Only rewrite powers and conditionals whose operands are provably scalar.
      // Excel array broadcasting must retain its existing evaluation path.
      const scalarNodes = new WeakMap<FormulaNode, boolean>();
      function scalar(node: FormulaNode): boolean {
        const known = scalarNodes.get(node);
        if (known !== undefined) return known;
        xml.charge();
        let result = false;
        if (node.kind === "literal" || node.kind === "omitted") result = true;
        else if (node.kind === "reference") result = !node.last && !node.label &&
          node.first.row !== undefined && node.first.column !== undefined;
        else if (node.kind === "unary" || node.kind === "parentheses") result = scalar(node.child);
        else if (node.kind === "binary") result = ![":", "union", "intersection", "label-intersection"].includes(node.op) &&
          scalar(node.left) && scalar(node.right);
        else if (node.kind === "call") result =
          (["TRUE", "FALSE", "NA"].includes(node.name) && node.args.length === 0) ||
          (["IF", "EXCEL.IF"].includes(node.name) && node.args.length >= 2 && node.args.length <= 3 ||
            ["IFERROR", "EXCEL.IFERROR", "EXCEL.POWER"].includes(node.name) && node.args.length === 2) && node.args.every(scalar);
        scalarNodes.set(node, result);
        return result;
      }
      function power(node: FormulaNode, base: FormulaNode, exponent: FormulaNode): FormulaNode {
        const result = odfExcelPower(node, base, exponent);
        // Charge repeated operands, including already expanded nested powers.
        visitFormula(result, child => xml.charge(Math.max(1, child.end - child.start)));
        return result;
      }
      function visit(node: FormulaNode): FormulaNode {
        xml.charge();
        if (node.kind === "call") {
          if (!Object.hasOwn(aliases, node.name)) aliases[node.name] = node.name.startsWith("ODF.") ? node.name.slice(4) : "ORG.GNUMERIC." + node.name;
          const args = node.args.map(visit);
          // Excel's zero dimensions return #REF!, native OFFSET returns #VALUE!.
          // Rename only dimensions known not to be zero; omitted sizes inherit
          // the source range. Dynamic dimensions must retain Excel semantics.
          if (node.name === "EXCEL.OFFSET" && args.length >= 3 && args.length <= 5 && args.slice(3).every(arg => {
            if (arg.kind === "omitted") return true;
            while (arg.kind === "parentheses" || arg.kind === "unary" && (arg.op === "+" || arg.op === "-")) {
              xml.charge(); arg = arg.child;
            }
            return arg.kind === "literal" && arg.value.kind === "number" && arg.value.value !== 0;
          })) return { ...node, name: "OFFSET", spelling: "OFFSET", args };
          if (["EXCEL.SIN", "EXCEL.COS", "EXCEL.TAN", "EXCEL.ASIN", "EXCEL.ACOS", "EXCEL.ATAN",
            "EXCEL.SINH", "EXCEL.COSH", "EXCEL.TANH"].includes(node.name) && args.length === 1) {
            const result = odfExcelTrig(node, args[0]!, context.environment.locale);
            visitFormula(result, child => xml.charge(Math.max(1, child.end - child.start)));
            return result;
          }
          if (node.name === "EXCEL.POWER" && node.args.length === 2 && scalar(node))
            return power(node, args[0]!, args[1]!);
          if (node.name === "EXCEL.IF" && node.args.length === 3) {
            const [condition, yes, no] = node.args;
            // XLSX roundtrips rename our Boolean guards to EXCEL.IF. Their
            // mask and false branch have identical shapes, so native IF is safe.
            if (condition?.kind === "call" && condition.name === "ISLOGICAL" && condition.args.length === 1 &&
              yes?.kind === "literal" && yes.value.kind === "number" && yes.value.value === 0 && no) {
              const operand = condition.args[0]!;
              xml.charge(operand.end - operand.start + no.end - no.start);
              if (source.slice(operand.start, operand.end) === source.slice(no.start, no.end))
                return { ...node, name: "IF", spelling: "IF", args };
            }
          }
          if ((node.name === "EXCEL.IF" || node.name === "EXCEL.IFERROR") && scalar(node)) {
            const name = node.name.slice(6);
            return { ...node, name, spelling: name, args };
          }
          if (node.name === "SUMPRODUCT" && args.length) {
            // OpenFormula also coerces Booleans. Source SUMPRODUCT ignores
            // them; normalize each array element while retaining text/errors.
            // Native ODF.SUMPRODUCT must keep its original coercion semantics.
            return { ...node, name: "ODF.SUMPRODUCT", spelling: "SUMPRODUCT", args: args.map(arg => {
              visitFormula(arg, child => xml.charge(Math.max(1, child.end - child.start)));
              return { ...node, name: "IF", spelling: "IF", args: [
                { ...node, name: "ISLOGICAL", spelling: "ISLOGICAL", args: [arg] },
                { start: node.start, end: node.end, kind: "literal", value: { kind: "number", value: 0 } }, arg
              ] };
            }) };
          }
          if (node.name === "EXCEL.COUNT") {
            // Native COUNT rejects invalid direct text; Excel ignores it. Count
            // each argument separately so one rejected scalar cannot hide the
            // numeric members of other arguments. References/arrays stay intact.
            const counts = args.map(arg => ({ ...node, name: "IFERROR", spelling: "IFERROR", args: [
              { ...node, name: "COUNT", spelling: "COUNT", args: [arg] },
              { start: node.start, end: node.end, kind: "literal" as const, value: { kind: "number" as const, value: 0 } }
            ] }));
            return counts.length === 1 ? counts[0]! : { ...node, name: "SUM", spelling: "SUM", args: counts };
          }
          if (node.name === "EXCEL.AVERAGE") {
            // Excel exposes intermediate sum overflow; native AVERAGE can
            // return a finite mean. SUM/COUNT also retain direct vs referenced
            // text/Boolean coercion, typed errors and the empty #DIV/0! result.
            const total = { ...node, name: "SUM", spelling: "SUM", args };
            const count = { ...node, name: "COUNT", spelling: "COUNT", args };
            visitFormula(count, child => xml.charge(Math.max(1, child.end - child.start)));
            return { start: node.start, end: node.end, kind: "binary", op: "/", left: total, right: count };
          }
          if (node.name === "EXCEL.MMULT" && args.length === 2) {
            // Native MMULT coerces text, booleans and blanks. Guard each matrix
            // member while retaining typed errors and live numeric operands.
            const matrices = args.map(arg => {
              // XLSX's internal spelling can collapse A1:A1 to A1. Calc treats
              // bare error references differently from explicit 1x1 matrices.
              const matrix = arg.kind === "reference" && !arg.last && !arg.label
                ? { ...arg, last: arg.first } : arg;
              const isNumber = { ...node, name: "ISNUMBER", spelling: "ISNUMBER", args: [matrix] };
              const isError = { ...node, name: "ISERROR", spelling: "ISERROR", args: [matrix] };
              const invalid: FormulaNode = { start: node.start, end: node.end,
                kind: "literal", value: { kind: "error", value: "#VALUE!" } };
              const error = { ...node, name: "IF", spelling: "IF", args: [isError, matrix, invalid] };
              // Bound duplicated nested expressions before serialization.
              for (let copy = 0; copy < 3; copy++)
                visitFormula(matrix, child => xml.charge(Math.max(1, child.end - child.start)));
              return { ...node, name: "IF", spelling: "IF", args: [isNumber, matrix, error] };
            });
            return { ...node, name: "MMULT", spelling: "MMULT", args: matrices };
          }
          if (["EXCEL.DMIN", "EXCEL.DMAX", "EXCEL.DAVERAGE"].includes(node.name) && args.length === 3) {
            // Native aggregates return #NUM! for empty numeric selections. DSUM
            // supplies Excel's zero while still propagating selected cell errors.
            const name = node.name.slice(6), aggregate = { ...node, name, spelling: name, args };
            const count = { ...aggregate, name: "DCOUNT", spelling: "DCOUNT" };
            const sum = { ...aggregate, name: "DSUM", spelling: "DSUM" };
            const empty: FormulaNode = name === "DAVERAGE" ? { start: node.start, end: node.end,
              kind: "binary", op: "/", left: sum,
              right: { start: node.start, end: node.end, kind: "literal", value: { kind: "number", value: 0 } } } : sum;
            // Charge duplicated arguments before serializing nested expansions.
            visitFormula(count, child => xml.charge(Math.max(1, child.end - child.start)));
            visitFormula(empty, child => xml.charge(Math.max(1, child.end - child.start)));
            return { ...node, name: "IF", spelling: "IF", args: [count, aggregate, empty] };
          }
          if (node.name === "EXCEL.CELL" && args.length === 2 && args[0]!.kind === "literal" &&
            args[0]!.value.kind === "string" && args[1]!.kind === "reference" && !args[1]!.label) {
            const type = args[0]!.value.value.toLowerCase();
            if (["address", "row", "col", "type", "contents"].includes(type)) {
              const cell = { ...node, name: "CELL", spelling: "CELL", args };
              if (type !== "contents") return cell;
              // Excel returns zero for an empty reference; native CELL can
              // return blank. Retain native typing for nonempty contents.
              const one: FormulaNode = { start: node.start, end: node.end, kind: "literal", value: { kind: "number", value: 1 } };
              const reference: FormulaNode = args[1]!.last ? { ...node, name: "INDEX", spelling: "INDEX", args: [args[1]!, one, one] } : args[1]!;
              const empty = { ...node, name: "ISBLANK", spelling: "ISBLANK", args: [reference] };
              visitFormula(reference, child => xml.charge(Math.max(1, child.end - child.start)));
              return { ...node, name: "IF", spelling: "IF", args: [empty,
                { ...one, value: { kind: "number", value: 0 } }, cell] };
            }
          }
          // Make empty styles explicit: Excel uses R1C1, native INDIRECT uses A1.
          if (["EXCEL.INDIRECT", "INDIRECT"].includes(node.name) && args.length === 2 && args[1]!.kind === "omitted")
            args[1] = { ...args[1]!, kind: "literal", value: { kind: "boolean", value: node.name === "INDIRECT" } };
          return { ...node, args };
        } else if (node.kind === "array") return { ...node, rows: node.rows.map(row => row.map(visit)) };
        else if (node.kind === "binary") {
          const left = visit(node.left), right = visit(node.right);
          return node.op === "EXCEL.^" && scalar(node) ? power(node, left, right) : { ...node, left, right };
        }
        else if (node.kind === "unary" || node.kind === "parentheses") return { ...node, child: visit(node.child) };
        return node;
      }
      const document = { ...parsed.document, root: visit(parsed.document.root) };
      return serializeExpression(document, { ...odfGrammar, functionExportAliases: aliases }, false, true, {
        quotedLabel(node) {
          const text = quotedLabelText(book, node, parsed.document.position, xml.charge);
          xml.charge(text.length); return text;
        }
      });
    }
    async function* names(scope?: string) {
      async function* entries() {
      for (const n of book.names ?? []) {
        xml.charge(); if (n.sheet !== scope) continue;
        const sheet = book.sheets.find(s => s.id === (n.position?.sheet ?? scope) || s.name === (n.position?.sheet ?? scope)) ?? book.sheets[0]!;
        const row = n.position?.row ?? 0, column = n.position?.column ?? 0;
        coordinate(row, MAX_SHEET_SIZE.rows); coordinate(column, MAX_SHEET_SIZE.columns);
        const formula = expression(n.expression, sheet, row, column);
        const address = formatA1(row, column), base = quoteFormulaString(sheet.name, "'", odfGrammar) + ".$" + address.slice(0, address.length - String(row + 1).length) + "$" + (row + 1);
        const parsed = parseExpression(n.expression, { maximumDepth: context.limits.formulaDepth, position: { sheet: sheet.id, row, column }, workbook: book,
          signal: context.signal, onWork: xml.charge, maximumLength: context.limits.workbookTextBytes ?? context.limits.outputBytes,
          maximumNodes: context.limits.workbookNodes ?? Infinity });
        yield parsed.ok && parsed.document.root.kind === "reference" && !parsed.document.root.label ? e("table:named-range", {
          "table:name": n.name, "table:cell-range-address": formula.slice(5, -1), "table:base-cell-address": base
        }) : e("table:named-expression", { "table:name": n.name, "table:expression": formula, "table:base-cell-address": base });
      }
      }
      yield* xml.stream("table:named-expressions", {}, entries());
    }
    const iteration = book.iteration;
    const calculation = book.unsupportedRecords?.find(record =>
      record.source === "Gnumeric_OpenCalc:openoffice" && record.kind === "calculation-settings");
    const matching = calculation ? odfAttributes(odfObject(calculation.data)?.xml, odfNamespaces.table) : {
      "case-sensitive": "false", "search-criteria-must-apply-to-whole-cell": "true",
      "use-regular-expressions": "false", "use-wildcards": "true"
    };
    const prelude = e("table:calculation-settings", { "table:null-year": 1930, "table:automatic-find-labels": String(book.automaticLabelLookup ?? false),
      "table:case-sensitive": matching["case-sensitive"], "table:precision-as-shown": String(book.fullPrecision === false),
      "table:search-criteria-must-apply-to-whole-cell": matching["search-criteria-must-apply-to-whole-cell"],
      "table:use-regular-expressions": matching["use-regular-expressions"], "table:use-wildcards": matching["use-wildcards"] },
    e("table:null-date", { "table:date-value": book.dateSystem === "1904" ? "1904-1-1" : "1899-12-30", "table:value-type": "date" }) +
      e("table:iteration", { "table:status": iteration?.enabled ? "enable" : "disable", "table:steps": iteration?.maximum ?? 100,
        "table:maximum-difference": iteration?.tolerance ?? 0.001 }));
    // Engine/source metadata is deeply owned. Capture mutable low-level SDK
    // metadata before incremental serialization can yield to its caller.
    function captureMetadata<T extends ImportedValue | undefined>(value: T): T {
      return value !== null && typeof value === "object" && !Object.isFrozen(value) ? snapshotRecords(value, context.limits) : value;
    }
    const definitions = await createOdfStyleDefinitions(book, xml, context, storage, admitContentBytes);
    const automatic = createOdfXmlTape(context, storage, admitContentBytes);
    metadataTapes.push(automatic);
    const validations = createOdfXmlTape(context, storage, admitContentBytes);
    metadataTapes.push(validations);
    const databaseRanges = createOdfXmlTape(context, storage, admitContentBytes);
    metadataTapes.push(databaseRanges);
    for (const record of book.unsupportedRecords ?? []) {
      xml.charge(); const v = odfObject(record.data), node = odfObject(v?.xml);
      if (record.source === "Gnumeric_OpenCalc:openoffice" && node) {
        if (record.kind === "content-validations") {
          for (const child of odfChildren(node)) await validations.append(xml.retainedFragments(captureMetadata(child)));
        } else if (record.kind === "database-ranges") await databaseRanges.append(xml.retainedFragments(captureMetadata(node)));
      }
    }
    async function* tables(): AsyncGenerator<Uint8Array> {
    for (const [index, sheet] of book.sheets.entries()) {
      xml.charge();
      const view = odfObject(sheet.view?.gnumeric) ?? {}, properties = odfChildren(sheet.view?.odf).find(n => odfObject(n)?.name === "table-properties");
      const originalProperties = odfAttributes(properties, odfNamespaces.gnm);
      const printRecords = (sheet.unsupportedRecords ?? []).filter(r => r.kind === "PrintInformation").flatMap(r => r.data ? [r.data] : []);
      const print = odfPrintProperties(printRecords, xml, extended);
      const layoutName = await definitions.register("stylesAutomatic", "style:page-layout", "pl" + index, {}, e("style:page-layout-properties", print));
      const masterName = await definitions.register("masters", "style:master-page", "mp" + index, { "style:page-layout-name": layoutName }, odfPrintHeaders(printRecords, xml));
      const sheetStyle = await definitions.register("contentAutomatic", "style:style", "ta" + index,
        { "style:family": "table", "style:master-page-name": masterName }, e("style:table-properties", {
        "table:display": sheet.visibility && sheet.visibility !== "visible" ? "false" : "true", "style:writing-mode": Number(view.RTL_Layout ?? 0) ? "rl-tb" : "lr-tb",
        ...(extended ? { "gnm:display-formulas": String(Boolean(Number(view.DisplayFormulas ?? 0))), "gnm:display-col-header": String(!Number(view.HideColHeader ?? 0)),
          "gnm:display-row-header": String(!Number(view.HideRowHeader ?? 0)), "gnm:tab-color": originalProperties["tab-color"], "gnm:tab-text-color": originalProperties["tab-text-color"] } : {}) }));
      const inputCells = sheet.cells;
      const addresses = storage ? new IntegerTable(storage, 128) : new Map<bigint, bigint>();
      const address = (row: number, column: number) => BigInt(row) << 14n | BigInt(column);
      let inputCellCount = 0;
      function admitCell(cell: Cell): bigint {
        coordinate(cell.row, MAX_SHEET_SIZE.rows); coordinate(cell.column, MAX_SHEET_SIZE.columns);
        if (++count > context.limits.cells) limit("cells");
        if (sourceCounts && inputCellCount >= sourceCounts.get(sheet.id)!)
          throw new SsconvertError("invalid-request", "ODF source coordinates changed during replay");
        inputCellCount++;
        return address(cell.row, cell.column);
      }
      for await (const cell of source?.cells(sheet.id) ?? inputCells) {
        const key = admitCell(cell);
        await addresses.set(key, BigInt(inputCellCount));
      }
      if (sourceCounts && inputCellCount !== sourceCounts.get(sheet.id))
        throw new SsconvertError("invalid-request", "ODF source coordinates changed during replay");
      async function addBlank(row: number, column: number): Promise<void> {
        const key = address(row, column);
        if (await addresses.get(key) !== undefined) return;
        if (++count > context.limits.cells) limit("cells");
        await addresses.set(key, 0n);
      }
      async function* indexedCells(): AsyncGenerator<Cell> {
        const entries = addresses instanceof Map ? [...addresses].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0) : addresses.entries();
        const cursor = source?.cells(sheet.id)[Symbol.asyncIterator](); let read = 0;
        try {
          for await (const [key, ordinal] of entries) {
            context.signal.throwIfAborted();
            if (ordinal === 0n) yield { row: Number(key >> 14n), column: Number(key & 0x3fffn), value: { kind: "blank" } };
            else if (cursor) {
              const next = await cursor.next();
              if (next.done || ordinal !== BigInt(++read) || address(next.value.row, next.value.column) !== key)
                throw new SsconvertError("invalid-request", "ODF source coordinates changed during replay");
              yield next.value;
            } else yield inputCells[Number(ordinal - 1n)]!;
          }
          if (cursor && !(await cursor.next()).done)
            throw new SsconvertError("invalid-request", "ODF source coordinates changed during replay");
        } finally { await cursor?.return?.(); }
      }
      const annotations = new Map<string,Record<string,string>>(), passive = new Map<string,string>(), originalParagraphs = new Map<string,{ text: string; richText: ImportedValue; xml: string; range: Range }>();
      const originalAnnotations = new Map<string,{ signature?: string; textSignature?: string; xml: string; node: Readonly<Record<string,ImportedValue>> }>();
      const cellMetadata: { range: Range; style?: string | undefined; validation?: string | undefined; link?: OdfAttributes | undefined; conditions?: Awaited<ReturnType<typeof writeOdfRegion>>["conditionalMaps"] }[] = [];
      const conditionalStyles = new Map<string, string>();
      const links = new Map<string,OdfAttributes>();
      const projectedValidations = xlsxValidationRegions(sheet, context, xml.charge);
      const records = [{ kind: "Styles", source: "xlsx", data: { children: projectedValidations } },
        { kind: "XlsxConditionalStyles", source: "xlsx", data: { children: xlsxConditionalRegions(book, sheet, context, xml.charge) } },
        ...sheet.unsupportedRecords ?? []];
      for (const record of records) {
        xml.charge(); const v = odfObject(record.data), node = odfObject(v?.xml);
        if (record.source === "Gnumeric_OpenCalc:openoffice" && node && typeof v?.row === "number" && typeof v.column === "number") {
          coordinate(v.row, MAX_SHEET_SIZE.rows); coordinate(v.column, MAX_SHEET_SIZE.columns);
          const key = `${v.row}:${v.column}`;
          if (record.kind === "table-cell") {
            const rows = typeof v.rows === "number" ? v.rows : 1, columns = typeof v.columns === "number" ? v.columns : 1;
            if (!Number.isSafeInteger(rows) || !Number.isSafeInteger(columns) || rows < 1 || columns < 1)
              throw new SsconvertError("invalid-request", "Invalid OpenDocument metadata repeat");
            const r = { startRow: v.row, startColumn: v.column, endRow: v.row + rows - 1, endColumn: v.column + columns - 1 }; range(r);
            cellMetadata.push({ range: r, style: odfAttributes(node, odfNamespaces.table)["style-name"] ?? (typeof v.styleName === "string" ? v.styleName : undefined),
              validation: typeof v.validation === "string" ? v.validation : undefined });
          } else if (record.kind === "p" && typeof v.sourceText === "string") {
            const rows = typeof v.rows === "number" ? v.rows : 1, columns = typeof v.columns === "number" ? v.columns : 1;
            const r = { startRow: v.row, startColumn: v.column, endRow: v.row + rows - 1, endColumn: v.column + columns - 1 }; range(r);
            const previous = originalParagraphs.get(key); originalParagraphs.set(key,{ text: v.sourceText, richText: v.sourceRichText ?? [],
              xml: (previous?.xml ?? "") + xml.retained(node, 0, href => translateOdfHyperlink(href, "normalize", xml.charge, sheetNames)), range: r });
          } else if (record.kind === "annotation" && namespaces.OO_NS_OFFICE!.includes(String(node.namespace))) {
            const legacy = node.namespace !== odfNamespaces.office;
            let textSignature: string | undefined;
            if (!legacy && typeof v.sourceComment === "string") {
              xml.charge(v.sourceComment.length);
              try {
                const signature: unknown = JSON.parse(v.sourceComment);
                if (Array.isArray(signature) && signature.length === 3) textSignature = JSON.stringify(signature.slice(1));
              } catch { /* An invalid source marker cannot establish unchanged text. */ }
            }
            originalAnnotations.set(key,{ ...(typeof v.sourceComment === "string" ? { signature: v.sourceComment } : {}),
              ...(textSignature === undefined ? {} : { textSignature }), xml: legacy ? "" : xml.retained(node),
              node: legacy ? upgradeOdfAnnotation(node, xml.charge) : node });
            await addBlank(v.row, v.column);
          } else {
            passive.set(key,(passive.get(key) ?? "") + xml.retained(node));
            await addBlank(v.row, v.column);
          }
        } else if (record.kind === "Styles" || record.kind === "XlsxConditionalStyles") for (const region of odfChildren(record.data)) {
          xml.charge(); const a = odfAttributes(region), style = odfChildren(region).find(n => odfObject(n)?.name === "Style");
          if (!style) continue;
          const r = { startRow: Number(a.startRow), endRow: Number(a.endRow), startColumn: Number(a.startCol), endColumn: Number(a.endCol) }; range(r);
          const metadata = await writeOdfRegion(style,r,`rg${index}_${cellMetadata.length}`,sheet,xml,cellStyles!,context,expression,sheetNames);
          if (record.kind !== "XlsxConditionalStyles") await automatic.append(metadata.styleXml);
          await validations.append(metadata.validationXml);
          cellMetadata.push({ range: r, style: record.source === "xlsx" ? undefined : metadata.styleName, validation: metadata.validationName, link: metadata.link,
            ...(record.kind === "XlsxConditionalStyles" ? { conditions: metadata.conditionalMaps } : {}) });
        } else if (record.kind === "Objects") for (const object of odfChildren(record.data)) {
          xml.charge(); const n = odfObject(object), a = odfAttributes(object);
          if ((n?.name === "CellComment" || n?.name === "GnmCellComment") && a.ObjectBound) {
            const address = parseExpression("=" + a.ObjectBound.split(":")[0], { maximumDepth: context.limits.formulaDepth, position: { sheet: sheet.id, row: 0, column: 0 }, signal: context.signal });
            if (address.ok && address.document.root.kind === "reference") {
              const ref = address.document.root.first, row = ref.row?.value ?? 0, column = ref.column?.value ?? 0, key = `${row}:${column}`;
              coordinate(row, MAX_SHEET_SIZE.rows); coordinate(column, MAX_SHEET_SIZE.columns);
              annotations.set(key,a);
              await addBlank(row, column);
            }
          } else await warning(`ODF ${profile} writer does not export sheet '${sheet.name}' object '${String(n?.name ?? "unknown")}'\n`,context,"odf-write-loss");
        }
      }
      const storedEvents = storage ? new IntegerTable(storage, 128) : undefined;
      const events = storedEvents ? undefined : new Set<number>();
      let maximumEvent = 0;
      async function addEvent(row: number): Promise<void> {
        maximumEvent = Math.max(maximumEvent, row);
        if (storedEvents) await storedEvents.set(BigInt(row), 0n);
        else events!.add(row);
      }
      await addEvent(0);
      async function* rowIntervals(): AsyncGenerator<readonly [number, number]> {
        async function* boundaries(): AsyncGenerator<number> {
          if (storedEvents) {
            for await (const [row] of storedEvents.entries()) yield Number(row);
          } else yield* [...events!].sort((a, b) => a - b);
        }
        let previous: number | undefined;
        for await (const row of boundaries()) {
          if (previous !== undefined) yield [previous, row - previous];
          previous = row;
        }
      }
      let maximumColumn = 0;
      for await (const cell of indexedCells()) {
        const node = cell.style?.gnumeric;
        const link = odfChildren(node).find(n => odfObject(n)?.name === "HyperLink"), a = odfAttributes(link);
        if (a.target) links.set(`${cell.row}:${cell.column}`, { "xlink:href": a.type === "GnmHLinkCurWB" ? translateOdfHyperlink(a.target, "export", xml.charge, sheetNames) : a.target,
          "xlink:type": "simple", "office:title": a.tip });
        maximumColumn = Math.max(maximumColumn, cell.column + 1);
        await addEvent(cell.row); await addEvent(cell.row + 1);
      }
      const admittedMerges: Range[] = [];
      for (const r of sheet.merges ?? []) {
        range(r);
        for (const previous of admittedMerges) {
          xml.charge();
          if (r.startRow <= previous.endRow && r.endRow >= previous.startRow &&
            r.startColumn <= previous.endColumn && r.endColumn >= previous.startColumn)
            throw new SsconvertError("invalid-request", "Invalid overlapping OpenDocument merges");
        }
        admittedMerges.push(r);
        await addEvent(r.startRow); await addEvent(r.startRow + 1); await addEvent(r.endRow); await addEvent(r.endRow + 1);
      }
      for (const { range: r } of cellMetadata) { await addEvent(r.startRow); await addEvent(r.endRow + 1); }
      const rowAxes = axes!.axis(), columnAxes = axes!.axis();
      for await (const axis of source?.axes ? source.axes(sheet.id, "rows") : sheet.rows ?? []) {
        coordinate(axis.index + (axis.repetitions ?? 1) - 1, MAX_SHEET_SIZE.rows);
        // Direct workbook exports have always used the first row record.
        if (await rowAxes.get(axis.index) === undefined) await rowAxes.add({ index: axis.index, ...(axis.repetitions === undefined ? {} : { repetitions: axis.repetitions }), ...(axis.sizePoints === undefined ? {} : { sizePoints: axis.sizePoints }), ...(axis.hidden === undefined ? {} : { hidden: axis.hidden }) });
        await addEvent(axis.index); await addEvent(axis.index + (axis.repetitions ?? 1));
      }
      for await (const axis of source?.axes ? source.axes(sheet.id, "columns") : sheet.columns ?? []) {
        coordinate(axis.index + (axis.repetitions ?? 1) - 1, MAX_SHEET_SIZE.columns);
        if (await columnAxes.get(axis.index) !== undefined) throw new SsconvertError("invalid-request", "Duplicate OpenDocument column metadata");
        await columnAxes.add({ index: axis.index, ...(axis.repetitions === undefined ? {} : { repetitions: axis.repetitions }), ...(axis.sizePoints === undefined ? {} : { sizePoints: axis.sizePoints }), ...(axis.hidden === undefined ? {} : { hidden: axis.hidden }) });
      }
      let rowCount = sheet.size?.rows ?? DEFAULT_SHEET_SIZE.rows;
      coordinate(rowCount - 1, MAX_SHEET_SIZE.rows);
      rowCount = Math.max(rowCount, maximumEvent);
      await addEvent(rowCount);
      async function* tableContent(): AsyncGenerator<string | Uint8Array> {
      let position = 0, columnOrdinal = 0;
      for await (const axis of columnAxes.values()) {
        if (axis.index > position) yield e("table:table-column", { "table:number-columns-repeated": axis.index - position });
        const name = `co${index}_${columnOrdinal++}`;
        await automatic.append(e("style:style", { "style:name": name, "style:family": "table-column" }, e("style:table-column-properties", {
          "style:column-width": axis.sizePoints === undefined ? undefined : axis.sizePoints + "pt" })));
        yield e("table:table-column", { "table:style-name": name, "table:number-columns-repeated": axis.repetitions, "table:visibility": axis.hidden ? "collapse" : "visible" }); position = axis.index + (axis.repetitions ?? 1);
      }
      let columnCount = Math.max(sheet.size?.columns ?? DEFAULT_SHEET_SIZE.columns, position);
      coordinate(columnCount - 1, MAX_SHEET_SIZE.columns);
      columnCount = Math.max(columnCount, maximumColumn);
      for (const { range: r } of cellMetadata) columnCount = Math.max(columnCount,r.endColumn + 1);
      for (const r of sheet.merges ?? []) columnCount = Math.max(columnCount,r.endColumn + 1);
      if (columnCount > position) yield e("table:table-column", { "table:number-columns-repeated": columnCount - position > 1 ? columnCount - position : undefined });
      const cursor = indexedCells(), axisCursor = rowAxes.values();
      try {
      let nextCell = await cursor.next(), nextAxis = await axisCursor.next();
      let event = 0;
      for await (const [row, repeat] of rowIntervals()) {
        if (row >= MAX_SHEET_SIZE.rows) break;
        xml.charge(); if (event++ % 64 === 0) { await new Promise<void>(resolve => setTimeout(resolve, 0)); context.signal.throwIfAborted(); }
        const cells = new Map<number, Cell>(), merges = (sheet.merges ?? []).filter(r => row >= r.startRow && row <= r.endRow);
        while (!nextCell.done && nextCell.value.row === row) {
          cells.set(nextCell.value.column, nextCell.value);
          nextCell = await cursor.next();
        }
        xml.charge(sheet.merges?.length ?? 0);
        xml.charge(cellMetadata.length);
        const metadata = cellMetadata.filter(m => row >= m.range.startRow && row <= m.range.endRow).reverse();
        const columns = new Set<number>();
        for (const c of cells.keys()) { columns.add(c); columns.add(c + 1); }
        for (const m of merges) { columns.add(m.startColumn); columns.add(m.startColumn + 1); columns.add(m.endColumn + 1); }
        for (const m of metadata) { columns.add(m.range.startColumn); columns.add(m.range.endColumn + 1); }
        while (!nextAxis.done && nextAxis.value.index + (nextAxis.value.repetitions ?? 1) <= row) nextAxis = await axisCursor.next();
        const axis = !nextAxis.done && nextAxis.value.index <= row ? nextAxis.value : undefined;
        const rowAttributes: Record<string, string | number | undefined> = {
          "table:number-rows-repeated": repeat > 1 ? repeat : undefined, "table:visibility": axis?.hidden ? "collapse" : undefined };
        if (axis?.sizePoints !== undefined) {
          const name = `ro${index}_${row}`; await automatic.append(e("style:style", { "style:name": name, "style:family": "table-row" },
            e("style:table-row-properties", { "style:row-height": axis.sizePoints + "pt" }))); rowAttributes["table:style-name"] = name;
        }
        async function* rowContent(): AsyncGenerator<string> {
        const stops = [...columns].sort((a,b) => a-b); let col = 0;
        for (const start of stops) {
          xml.charge(); if (start < col || start >= MAX_SHEET_SIZE.columns) continue;
          if (start > col) yield e("table:table-cell", start - col > 1 ? { "table:number-columns-repeated": start - col } : {});
          const cell = cells.get(start), merge = merges.find(r => start >= r.startColumn && start <= r.endColumn);
          const meta = metadata.find(m => start >= m.range.startColumn && start <= m.range.endColumn);
          const covered = merge && (row !== merge.startRow || start !== merge.startColumn);
          if (covered && !cell) {
            const next = Math.min(merge.endColumn + 1, stops.find(s => s > start) ?? merge.endColumn + 1);
            yield e("table:covered-table-cell", next - start > 1 ? { "table:number-columns-repeated": next - start } : {}); col = next; continue;
          }
          if (!cell && !merge && !meta) { col = start; continue; }
          const a: Record<string, string | number | undefined> = {};
          if (cell && !cell.formula && cell.value.kind === "error") {
            if (extended) a["gnm:error-value"] = cell.value.value;
            a["table:formula"] = "of:=" + cell.value.value;
          }
          if (merge && !covered) { a["table:number-columns-spanned"] = merge.endColumn - merge.startColumn + 1; a["table:number-rows-spanned"] = merge.endRow - merge.startRow + 1; }
          const key = `${row}:${start}`;
          const group = sheet.formulaGroups?.find(g => g.kind === "array" && row >= g.range.startRow && row <= g.range.endRow && start >= g.range.startColumn && start <= g.range.endColumn);
          xml.charge(sheet.formulaGroups?.length ?? 0);
          if (cell?.formula && (!group || row === group.range.startRow && start === group.range.startColumn)) {
            a["table:formula"] = expression(cell.formula, sheet, row, start);
            if (group) { range(group.range); a["table:number-matrix-columns-spanned"] = group.range.endColumn - start + 1; a["table:number-matrix-rows-spanned"] = group.range.endRow - row + 1; }
          }
          a["table:content-validation-name"] = metadata.find(m => {
            xml.charge(); return m.validation !== undefined && start >= m.range.startColumn && start <= m.range.endColumn;
          })?.validation;
          const baseStyle = metadata.find(m => m.style && start >= m.range.startColumn && start <= m.range.endColumn)?.style;
          if (baseStyle) a["table:style-name"] = baseStyle;
          let content = passive.get(key) ?? "";
          const annotation = annotations.get(key), originalAnnotation = originalAnnotations.get(key);
          const commentSignature = annotation ? JSON.stringify([annotation.Author ?? null, annotation.Text ?? "", annotation.TextFormat ?? null]) : undefined;
          xml.charge((commentSignature?.length ?? 0) + (originalAnnotation?.signature?.length ?? 0));
          if (originalAnnotation?.xml && (originalAnnotation.signature === undefined || originalAnnotation.signature === commentSignature)) content += originalAnnotation.xml;
          else if (annotation) {
            const value = annotation.Text ?? "", textSignature = JSON.stringify([value, annotation.TextFormat ?? null]);
            xml.charge(textSignature.length);
            const keepText = originalAnnotation?.textSignature === textSignature;
            let paragraphs = "";
            if (!keepText) {
              const runs = readGnumericRichText(annotation.TextFormat, xml.charge);
              const text = runs?.length ? await writeOdfRichText(value,runs,xml,definitions,extended,undefined,false) : xml.text(value);
              paragraphs = e("text:p", {}, text);
            }
            const retained = originalAnnotation ? odfChildren(originalAnnotation.node).filter(child => {
              xml.charge(); const node = odfObject(child);
              return !(!keepText && node?.name === "p" && node.namespace === odfNamespaces.text || node?.name === "creator" && node.namespace === odfNamespaces.dc);
            }).map(child => xml.retained(child)).join("") : "";
            const body = (annotation.Author === undefined ? "" : e("dc:creator", {}, xml.escape(annotation.Author))) + retained + paragraphs;
            content += originalAnnotation ? xml.retained(originalAnnotation.node,0,undefined,false,body) : e("office:annotation", {}, body);
          }
          if (cell) {
            const style = await cellStyles!.register(cell);
            // Native maps already carry the complete base style; the translated
            // conditional region is an overlay for other spreadsheet formats.
            const nativeMaps = odfChildren(cell.style?.odf).some(child => {
              xml.charge(); return odfObject(child)?.name === "map" && odfObject(child)?.namespace === odfNamespaces.style;
            });
            if (style.name && (!baseStyle || nativeMaps)) a["table:style-name"] = style.name;
            const value = cell.formula ? cell.cachedResult ?? cell.value : cell.value;
            if (value.kind === "number") {
              if (!Number.isFinite(value.value)) throw new SsconvertError("invalid-request", "Invalid OpenDocument numeric value");
              if (style.kind === "date") {
                const date = serialDate(value.value, { book });
                if (!date) throw new SsconvertError("unsupported-feature", "Unsupported ssconvert feature: OpenDocument date outside supported calendar");
                a["office:value-type"] = "date";
                const seconds = Math.round((value.value - Math.floor(value.value)) * 86400) % 86400;
                a["office:date-value"] = date.toISOString().slice(0,10) + (value.value !== Math.floor(value.value) ? "T" + [Math.floor(seconds/3600), Math.floor(seconds/60)%60, seconds%60].map(n => String(n).padStart(2,"0")).join(":") : "");
              } else if (style.kind === "time" && value.value >= 0 && Number.isFinite(value.value * 86400)) {
                a["office:value-type"] = "time"; const seconds = value.value * 86400, remainder = seconds % 60;
                a["office:time-value"] = `PT0${durationComponent(Math.floor(seconds/3600))}H${String(Math.floor(seconds/60)%60).padStart(2,"0")}M${remainder < 10 ? "0" : ""}${durationComponent(remainder)}S`;
              } else { a["office:value-type"] = "float"; a["office:value"] = value.value; }
            }
            else if (value.kind === "boolean") { a["office:value-type"] = "boolean"; a["office:boolean-value"] = String(value.value); }
            else if (value.kind === "string" || value.kind === "error") {
              a["office:value-type"] = "string";
              if (cell.formula || value.kind === "error") a["office:string-value"] = value.value;
              if (value.kind === "error" && !cell.formula) { a["table:formula"] = "of:=" + value.value; if (extended) a["gnm:error-value"] = value.value; }
            }
            xml.charge(originalParagraphs.size);
            const renderedText = cell.displayedText ?? await renderCellText(cell, book, context), paragraph = originalParagraphs.get(key) ??
              [...originalParagraphs.values()].find(p => row >= p.range.startRow && row <= p.range.endRow && start >= p.range.startColumn && start <= p.range.endColumn);
            const link = meta?.link ?? links.get(key);
            // Calc's URL field collects character data, ignoring whitespace child elements.
            const richText = value.kind === "string" && renderedText === value.value ? cell.richText : undefined;
            const originalRich = JSON.stringify(paragraph?.richText ?? []), currentRich = JSON.stringify(richText ?? []);
            xml.charge(originalRich.length + currentRich.length);
            if (paragraph?.text === renderedText && originalRich === currentRich) content += paragraph.xml;
            else {
              const rendered = richText?.length ? await writeOdfRichText(renderedText, richText, xml, definitions, extended, link)
                : link ? e("text:a", link, xml.escape(renderedText)) : xml.text(renderedText);
              content += e("text:p", {}, rendered);
            }
          }
          const conditions = metadata.flatMap(m => {
            xml.charge(); return start >= m.range.startColumn && start <= m.range.endColumn ? m.conditions ?? [] : [];
          }).sort((a, b) => { xml.charge(); return a.priority - b.priority; });
          if (conditions.length) {
            const unique = [...new Map(conditions.map(condition => [condition.xml, condition])).values()];
            if (unique.slice(0, -1).some(condition => !condition.stopIfTrue))
              throw new SsconvertError("unsupported-feature", `Unsupported XLSX conditional formatting in '${sheet.name}': cumulative conditional styles`);
            const maps = unique.map(condition => condition.xml).join("");
            const key = JSON.stringify([a["table:style-name"], maps]); xml.charge(key.length);
            let name = conditionalStyles.get(key);
            if (!name) {
              name = `xc${index}_${conditionalStyles.size}`;
              conditionalStyles.set(key, name);
              await automatic.append(e("style:style", { "style:name": name, "style:family": "table-cell", "style:parent-style-name": a["table:style-name"] }, maps));
            }
            a["table:style-name"] = name;
          }
          const next = !cell && !merge && meta ? Math.min(meta.range.endColumn + 1, stops.find(s => s > start) ?? meta.range.endColumn + 1) : start + 1;
          if (next - start > 1) a["table:number-columns-repeated"] = next - start;
          yield e(covered ? "table:covered-table-cell" : "table:table-cell", a, content); col = next;
        }
        if (col < columnCount) yield e("table:table-cell", { "table:number-columns-repeated": columnCount - col > 1 ? columnCount - col : undefined });
        }
        yield* xml.stream("table:table-row", rowAttributes, rowContent());
      }
      yield* names(sheet.id);
      } finally { await Promise.all([cursor.return(undefined), axisCursor.return(undefined)]); }
      }
      yield* xml.stream("table:table", { "table:name": sheet.name, "table:style-name": sheetStyle,
        ...(typeof sheet.view?.odfPrint === "string" ? { "table:print": sheet.view.odfPrint } : {}) }, tableContent());
    }
    }
    // Cell traversal registers styles before the document's style declarations.
    // Stage encoded tables in caller storage, coalescing small row fragments.
    const tableTape = storage ? new ZipWriteChain(storage, 16384, context.signal, async signal => { signal.throwIfAborted(); }) : undefined;
    let tableBytes = 0;
    for await (const bytes of tables()) {
      admitContentBytes(bytes.length);
      if (!tableTape) { bufferedTables.push(bytes.slice()); continue; }
      for (let offset = 0; offset < bytes.length;) {
        const take = Math.min(tableBuffer.length - tableBytes, bytes.length - offset);
        tableBuffer.set(bytes.subarray(offset, offset + take), tableBytes);
        tableBytes += take; offset += take;
        if (tableBytes === tableBuffer.length) { await tableTape.append([tableBuffer], tableBytes); tableBytes = 0; }
      }
    }
    if (tableTape && tableBytes) await tableTape.append([tableBuffer.subarray(0, tableBytes)], tableBytes);
    async function* tableData() {
      if (tableTape) yield* tableTape.read(); else yield* bufferedTables;
    }
    const labelSheets = new Map(book.sheets.map(sheet => { xml.charge(); return [sheet.id, sheet] as const; }));
    async function* labelRanges() {
    for (const sheet of book.sheets) for (const pair of sheet.labelRanges ?? []) {
      xml.charge(); range(pair.labels); range(pair.data);
      if (pair.axis !== "row" && pair.axis !== "column") throw new SsconvertError("invalid-request", "Invalid OpenDocument label orientation");
      const dataSheet = pair.dataSheet === undefined ? sheet : labelSheets.get(pair.dataSheet);
      if (!dataSheet) throw new SsconvertError("unsupported-feature", "OpenDocument label data sheet is not exported");
      const absolute = (row: number, column: number) => "$" + formatA1(0, column).slice(0, -1) + "$" + (row + 1);
      const address = (r: Range, name: string) => "$" + quoteFormulaString(name, "'", odfGrammar) + "." + absolute(r.startRow, r.startColumn) +
        ":." + absolute(r.endRow, r.endColumn);
      yield e("table:label-range", { "table:label-cell-range-address": address(pair.labels, sheet.name),
        "table:data-cell-range-address": address(pair.data, dataSheet.name), "table:orientation": pair.axis });
    }
    }
    async function* spreadsheetContent() {
      yield prelude;
      if (validations.hasContent) yield* xml.stream("table:content-validations", {}, validations.render());
      yield* tableData();
      if (book.sheets.some(sheet => sheet.labelRanges?.length)) yield* xml.stream("table:label-ranges", {}, labelRanges());
      yield* names(); yield* databaseRanges.render();
    }
    const parts = new Map<string, string | Uint8Array | AsyncIterable<Uint8Array>>(), encoder = new TextEncoder();
    if (wrapped) context.own(() => { for (const bytes of parts.values()) if (bytes instanceof Uint8Array) bytes.fill(0); });
    function retainedChildren(value: ImportedValue | undefined) {
      const children = captureMetadata(odfChildren(value));
      return (async function* () { for (const child of children) yield* xml.retainedFragments(child); })();
    }
    function part(name: string, value: string | AsyncIterable<Uint8Array>) {
      parts.set(name, typeof value === "string" && (!storage || encryptionProfile) ? encoder.encode(value) : value);
    }
    part("mimetype", "application/vnd.oasis.opendocument.spreadsheet");
    async function* content() {
      yield e("office:scripts");
      yield* xml.stream("office:font-face-decls", {}, definitions.render("fonts"));
      async function* automaticStyles() {
        yield* definitions.render("contentAutomatic"); yield* automatic.render();
      }
      yield* xml.stream("office:automatic-styles", {}, automaticStyles());
      yield* xml.stream("office:body", {}, xml.stream("office:spreadsheet", {}, spreadsheetContent()));
    }
    part("content.xml", xml.documentStream("office:document-content", content()));
    async function* styleSections() {
      yield* xml.stream("office:font-face-decls", {}, definitions.render("fonts"));
      // Gnumeric resolves mapped text styles from styles.xml, including the
      // fourth section of accounting formats.
      async function* commonStyles() { yield* definitions.render("styles"); yield* cellStyles!.render(); }
      yield* xml.stream("office:styles", {}, commonStyles());
      yield* xml.stream("office:automatic-styles", {}, definitions.render("stylesAutomatic"));
      yield* xml.stream("office:master-styles", {}, definitions.render("masters"));
    }
    part("styles.xml", xml.documentStream("office:document-styles", styleSections()));
    part("meta.xml", xml.document("office:document-meta", e("office:meta", {}, e("meta:generator", {}, "Gnumeric/1.12.61"))));
    const settings = writeOdfSettings(book, extended, xml.charge);
    part("settings.xml", xml.documentStream("office:document-settings", retainedChildren(settings)));
    for (const record of book.unsupportedRecords ?? []) {
      xml.charge(); const v = odfObject(record.data);
      if (record.source !== "Gnumeric_OpenCalc:openoffice" || !v) continue;
      if ((record.kind === "embedded-resource" || record.kind === "embedded-document") && typeof v.path === "string") {
        const path = v.path;
        if (parts.has(path) || path.startsWith("/") || path.includes("\\") || path.split("/").some(p => !p || p === "." || p === ".."))
          throw new SsconvertError("invalid-request", "Invalid OpenDocument embedded path");
        if (record.kind === "embedded-document") {
          const root = odfObject(v.xml);
          if (root?.name !== "document-content" && root?.name !== "document-styles")
            throw new SsconvertError("invalid-request", "Invalid OpenDocument embedded document root");
          part(path, xml.documentStream("office:" + root.name, retainedChildren(v.xml)));
        }
        else if (v.encoding === "hex" && typeof v.bytes === "string") {
          xml.charge(v.bytes.length);
          if (v.bytes.length % 2 || [...v.bytes].some(c => !"0123456789abcdefABCDEF".includes(c))) throw new SsconvertError("invalid-request", "Invalid OpenDocument embedded bytes");
          if (v.bytes.length / 2 > context.limits.outputBytes) limit("embedded bytes");
          const bytes = new Uint8Array(v.bytes.length/2);
          for (let i=0;i<bytes.length;i++) bytes[i] = parseInt(v.bytes.slice(i*2,i*2+2),16);
          parts.set(path,bytes);
        }
      } else if (record.kind === "document-meta" && v.xml) {
        part("meta.xml", xml.documentStream("office:" + record.kind, retainedChildren(v.xml)));
      }
    }
    const encryptionParts = encryptionProfile ? new Map<string, Uint8Array>() : undefined;
    if (encryptionParts) for (const [name, value] of parts) {
      const bytes = typeof value === "string" ? encoder.encode(value) : value instanceof Uint8Array ? value : await collectOdfArchive(value);
      parts.set(name, bytes); encryptionParts.set(name, bytes);
    }
    const protectedParts = encryptionProfile === undefined || wrapped ? undefined : await encryptOdfParts(encryptionParts!, context, xml, encryptionProfile);
    part("META-INF/manifest.xml", '<?xml version="1.0" encoding="UTF-8"?>' + e("manifest:manifest", {
      "xmlns:manifest": "urn:oasis:names:tc:opendocument:xmlns:manifest:1.0", "manifest:version": "1.2" },
    e("manifest:file-entry", { "manifest:full-path": "/", "manifest:media-type": "application/vnd.oasis.opendocument.spreadsheet", "manifest:version": "1.2" }) +
      (book.unsupportedRecords ?? []).filter(r => r.kind === "embedded-document").flatMap(r => {
        const v = odfObject(r.data); return typeof v?.path === "string" && v.path.endsWith("/content.xml") ? [e("manifest:file-entry", {
          "manifest:full-path": v.path.slice(0,-"content.xml".length), "manifest:media-type": "application/vnd.oasis.opendocument.chart" })] : [];
      }).join("") +
      [...parts.keys()].filter(n => n !== "mimetype").map(n => e("manifest:file-entry", { "manifest:full-path": n, "manifest:media-type": n.endsWith(".xml") ? "text/xml" : n.endsWith(".png") ? "image/png" : n.endsWith(".jpg") || n.endsWith(".jpeg") ? "image/jpeg" : "",
        "manifest:size": protectedParts?.get(n)?.size }, protectedParts?.get(n)?.declaration ?? "")).join("")));
    let memberCount = 0;
    async function* packageParts(values: ReadonlyMap<string, string | Uint8Array | AsyncIterable<Uint8Array>>, encrypted = protectedParts): AsyncGenerator<Uint8Array> {
      if (values.size > zipLimits.maxMembers - memberCount) limit("ZIP members");
      memberCount += values.size;
      const entries: ZipEntry[] = []; let bytes = 0;
      const staged = storage ? zip.createStagedWriter(storage, zipLimits, context.signal) : undefined;
      try {
        for (const [name, value] of values) {
          const payload = encrypted?.get(name)?.bytes ?? value;
          const attributes = { modified: new Date("2000-01-01Z"), mode: 0o644,
            directory: false, symlink: false, compression: name === "mimetype" || encrypted?.has(name) ? "store" as const : "deflate" as const };
          if (staged) {
            async function* text() {
              if (typeof payload === "string" || payload instanceof Uint8Array) yield payload;
              else yield* payload;
            }
            async function* chunks() {
              for await (const chunk of encodeTextStream(text(), "UTF-8", false, context)) {
                xml.charge(chunk.length); bytes += chunk.length;
                if (bytes > context.limits.outputBytes) limit("output bytes");
                yield chunk;
              }
            }
            await staged.addSource(name, chunks(), attributes);
          } else {
            const encoded = typeof payload === "string" ? encoder.encode(payload) : payload instanceof Uint8Array ? payload : await collectOdfArchive(payload);
            xml.charge(encoded.length); bytes += encoded.length;
            if (bytes > context.limits.outputBytes) limit("output bytes");
            entries.push(await zip.makeZipEntry(name, encoded, attributes, zipLimits, context.signal));
          }
        }
        if (staged) yield* staged.finish();
        else yield await zip.writeZipArchive({ entries, comment: new Uint8Array() }, zipLimits, context.signal);
      } catch (error) { context.signal.throwIfAborted(); if (error instanceof CodecError && error.code === "resource-limit") limit("output package"); throw error; }
      finally { if (wrapped) for (const entry of entries) entry.data.fill(0); }
    }
    if (!wrapped) { yield* packageParts(parts); return; }
    if (parts.size + 3 > zipLimits.maxMembers) limit("ZIP members");
    const inner = await collectOdfArchive(packageParts(parts));
    try {
      const encrypted = await encryptOdfParts(new Map([["encrypted-package", inner]]), context, xml, encryptionProfile!);
      const member = encrypted.get("encrypted-package")!, mime = encryptionParts!.get("mimetype")!;
      const manifest = '<?xml version="1.0" encoding="UTF-8"?>' + e("manifest:manifest", {
        "xmlns:manifest": odfNamespaces.manifest, "xmlns:loext": odfEncryptionNamespace, "manifest:version": "1.4" },
        e("manifest:file-entry", { "manifest:full-path": "encrypted-package", "manifest:media-type": new TextDecoder().decode(mime),
          "manifest:size": member.size }, member.declaration));
      yield* packageParts(new Map([["mimetype", mime], ["META-INF/manifest.xml", encoder.encode(manifest)],
        ["encrypted-package", member.bytes]]), encrypted);
    } finally {
      inner.fill(0);
      for (const bytes of parts.values()) if (bytes instanceof Uint8Array) bytes.fill(0);
    }
    } catch (error) { failure = { error }; throw error; }
    finally {
      for (const tape of metadataTapes) tape.dispose();
      cellStyles?.dispose(); tableBuffer.fill(0); for (const bytes of bufferedTables) bytes.fill(0);
      await close().catch(error => {
        if (failure) throw new AggregateError([failure.error, error], "ODF export and storage cleanup failed");
        throw error;
      });
    }
  };
}
