import { axisStyleRegions } from "./axis-style-regions.js";
import { readXlsb } from "./xlsb.js";
import { normalizeVml } from "./vml.js";
import { odfDatabaseTables } from "./odf-database-tables.js";
import {odfBorderExtent} from "@poe-code/spreadsheet-engine/codecs/odf-border-extent";
import { xlsxColumnWidthPoints as columnWidthPoints } from "@poe-code/spreadsheet-engine/codecs/excel-column-width";
import { writeOdfCharts } from "./odf-chart.js";
import { odfAttributes, odfChildren, odfNamespaces, odfObject } from "@poe-code/spreadsheet-engine/codecs/odf-write-support";
import { expandAxes } from "@poe-code/spreadsheet-ast";
import { readXlsxPivots, createXlsxPivots, type PivotPart } from "./xlsx-pivots.js";
import { readXlsxControls } from "./xlsx-controls.js";
import { readDataTable, writeDataTable } from "./data-tables.js";
import { createAxisStorage } from "@poe-code/spreadsheet-engine/workbook/axis-storage";
import { createXlsxCellStorage } from "./cell-storage.js";
import { createWorksheetIndexes, type XlsxSharedFormula } from "./worksheet-indexes.js";
import { createWorksheetStorage } from "./worksheet-storage.js";
import { createSharedStringStorage } from "./shared-string-storage.js";
import { readXlsxDynamicArrays, readXlsxCellMetadata, readXlsxRichErrors, writeXlsxCellMetadata, writeMetadataXml, xlsxRichValueParts } from "./xlsx-cell-metadata.js";
import { writeXlsxTheme } from "./xlsx-theme.js";
import { writeXlsxWorkbookProtection } from "./xlsx-workbook-protection.js";
import type { Codec, WorkbookSource } from "@poe-code/spreadsheet-engine/codecs/types";
import { ownWorkbookSource } from "@poe-code/spreadsheet-engine/workbook/source";
import { IntegerTable } from "@poe-code/safe-fs/storage";
import { foldSheetName } from "@poe-code/spreadsheet-ast/case-fold";
import { XlsxExternalLinkWriter } from "./external-link-export.js";
import { resolveExternalLinks } from "./external-links.js";
import { encodeTextStream } from "@poe-code/spreadsheet-engine/encoding/encode-stream";
import { createStoredZipEntries, ZipStorageFailure, ZipWriteChain, ZipDirectoryIndex, yieldEventLoop } from "@poe-code/office-package";
import { ownedRangeSource } from "@poe-code/spreadsheet-engine/range-input";
import { createZipCodec, CodecError, type ZipLimits, type ZipEntry, type ZipStreamEntry, type ZipSource } from "@poe-code/office-package";
import { expandIndexSheetAreas } from "@poe-code/spreadsheet-engine/formulas/index-sheet-areas";
import { parseXmlStream, XmlLimitError, type XmlElement, type XmlContent, type XmlStreamLimits } from "@poe-code/safe-fs/xml";
import { SsconvertError, type CapabilityContext, type RangeSource } from "@poe-code/spreadsheet-engine/contracts";
import { parseA1, formatA1, type Cell, type CellValue, type Workbook, type Sheet, type Range, type RichTextRun,
  type ImportedValue, type AxisMetadata, type FormulaGroup, type NamedExpression, type UnsupportedRecord } from "@poe-code/spreadsheet-ast";
import type { ParsePosition } from "@poe-code/spreadsheet-engine/formulas/ast";
import { parseExpression } from "@poe-code/spreadsheet-engine/formulas/parser";
import { excelGrammar, gnumericGrammar } from "@poe-code/spreadsheet-engine/formulas/conventions";
import { quoteFormulaString, serializeExpression } from "@poe-code/spreadsheet-engine/formulas/serialization";
import { rewriteReferences, visitFormula } from "@poe-code/spreadsheet-engine/formulas/rewriting";
import { xlsxSchemas, xlsxNamespaces, type XlsxSchemaNode } from "./xlsx-schema.js";
import { converterLocale } from "@poe-code/spreadsheet-engine/locale/runtime";
import { readXlsxMetadata, readXlsxComments, gnode } from "./xlsx-metadata.js";
import { xlsxProtectionDefaults, xlsxPasswordAlgorithmFields } from "./xlsx-sheet-settings.js";
import { readXlsxStyles, readXlsxString } from "./xlsx-styles.js";
import { decodeXlsxString, encodeXlsxString } from "@poe-code/spreadsheet-engine/codecs/xlsx-strings";
import { createXlsxXml, escapeXlsx, writeRichString, metadataNode, type Attributes } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { snapshotXlsxWorkbook } from "./xlsx-write-input.js";
import { createXlsxStyles, styleRecord } from "./xlsx-write-styles.js";
import { writeXlsxSheetMetadata, writeXlsxProperties } from "./xlsx-write-metadata.js";
import { gnumericNumber } from "@poe-code/spreadsheet-engine/codecs/gnumeric-number";
import { recalculateWorkbook } from "@poe-code/spreadsheet-engine/formulas/evaluator";
import { formulaSemanticsAttributes, readFormulaSemantics, readOpenFormula } from "./formula-semantics.js";

// ISO cells are numeric spreadsheet dates, independent of locale and timezone.
function isoDateSerial(source: string, date1904: boolean): number {
  const text = source.endsWith("Z") ? source.slice(0, -1) : source;
  const parts = text.split("T");
  const hasDate = parts[0]!.includes("-");
  if (parts.length > 2 || !hasDate && parts.length !== 1) invalid("invalid ISO date cell");
  let serial = 0;
  const digits = (part: string): boolean => part.length > 0 && [...part].every(c => c >= "0" && c <= "9");
  if (hasDate) {
    const dateParts = parts[0]!.split("-");
    if (dateParts.length !== 3 || dateParts[0]!.length !== 4 || !dateParts.every(digits)) invalid("invalid ISO date cell");
    const [year, month, day] = dateParts.map(Number) as [number, number, number];
    const date = new Date(0); date.setUTCFullYear(year, month - 1, day); date.setUTCHours(0, 0, 0, 0);
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) invalid("invalid ISO date cell");
    const days = date.getTime() / 86400000;
    serial = days + (date1904 ? 24107 : days < -25508 ? 25568 : 25569);
  }
  const time = hasDate ? parts[1] : parts[0];
  if (time !== undefined) {
    const clock = time.split(":");
    if (clock.length !== 3 || !digits(clock[0]!) || !digits(clock[1]!) ||
      clock[2]!.split(".").length > 2 || !clock[2]!.split(".").every(digits)) invalid("invalid ISO date cell");
    const [hour, minute, second] = clock.map(Number) as [number, number, number];
    if (hour >= 24 || minute >= 60 || second >= 60) invalid("invalid ISO date cell");
    serial += (hour * 3600 + minute * 60 + second) / 86400;
  }
  return serial;
}

// Only these names use unprefixed identities in the shared spreadsheet model.
const unprefixedNames = new Set(["Print_Area", "Sheet_Title", "_FilterDatabase"]);

const standardErrors = new Set(["#NAME?", "#REF!", "#VALUE!", "#NUM!", "#DIV/0!", "#N/A", "#NULL!", "#CALC!", "#SPILL!"]);

const spreadsheetNamespaces = new Set(xlsxNamespaces["XL_NS_SS"]);
const relationships = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const threadedRelationships = "http://schemas.microsoft.com/office/2017/10/relationships/";
const threadedNamespace = "http://schemas.microsoft.com/office/spreadsheetml/2018/threadedcomments";
const strictRelationships = "http://purl.oclc.org/ooxml/officeDocument/relationships";
const packageRelationships = "http://schemas.openxmlformats.org/package/2006/relationships";
function warningBytes(message: string, context: CapabilityContext): Uint8Array {
  const text = converterLocale(context.environment) === "C"
    ? Array.from(message, character => character.codePointAt(0)! < 128 ? character : "?").join("") : message;
  return new TextEncoder().encode(text);
}
const schemaEdges = Object.fromEntries(Object.entries(xlsxSchemas).map(([name, schema]) => {
  const edges = new Map<string, XlsxSchemaNode[]>();
  for (const node of schema) { const key = node[0] + ":" + node[3]; const list = edges.get(key) ?? []; list.push(node); edges.set(key, list); }
  return [name, edges];
}));
async function recognize(root: XmlElement, schema: string, context: CapabilityContext,
  streamed?: { children(root: XmlElement): AsyncIterable<XmlElement>; stage(parent: XmlElement, node: XmlElement): Promise<boolean>; complete?(parent: XmlElement, node: XmlElement): void }): Promise<XmlElement> {
  const edges = schemaEdges[schema]; if (!edges) return root;
  async function visit(node: XmlElement, parent: string, ancestors: readonly string[]): Promise<XmlElement | undefined> {
    context.signal.throwIfAborted();
    const matches = edges!.get(parent + ":" + node.localName) ?? [];
    const match = matches.find(m => xlsxNamespaces[m[2]]?.includes(node.namespace));
    if (!match) {
      if (ancestors.length === 0 && schema === "xlsx_sheet_dtd") invalid("unrecognized worksheet root");
      if (node.name.includes(":") && !Object.values(xlsxNamespaces).some(namespaces => namespaces.includes(node.namespace))) return undefined;
      const message = `Unexpected element '${node.name}' in state : \n\t${ancestors.join(" -> ")}\n`;
      await context.diagnostic?.({ code: "xlsx-unknown-element", severity: "warning", message,
        bytes: warningBytes(message, context) });
      return undefined;
    }
    if (node.localName === "ext") return node;
    const accepted: XmlElement[] = [];
    // Streamed records serialize ordered content. Keep it aligned with the
    // recognized children rather than retaining rejected raw descendants.
    const content: XmlContent[] | undefined = streamed ? [] : undefined;
    let contentAt = 0;
    for await (const item of streamed ? streamed.children(node) : node.children) {
      if (content) {
        while (contentAt < node.content.length && node.content[contentAt] !== item) content.push(node.content[contentAt++]!);
        contentAt++;
      }
      const child = await visit(item, match[1], [...ancestors, node.localName]);
      if (child && !(await streamed?.stage(node, child))) { accepted.push(child); content?.push(child); }
    }
    if (content) while (contentAt < node.content.length) content.push(node.content[contentAt++]!);
    const namespace = xlsxNamespaces[match[2]]?.[0] ?? node.namespace;
    const attributes = node.attributes.map(attribute => {
      const key = Object.keys(xlsxNamespaces).find(key => xlsxNamespaces[key]!.includes(attribute.namespace));
      const namespace = key ? xlsxNamespaces[key]![0]! : attribute.namespace;
      return namespace === attribute.namespace ? attribute : { ...attribute, namespace };
    });
    const unchanged = namespace === node.namespace && attributes.every((attribute, i) => attribute === node.attributes[i])
      && accepted.length === node.children.length && accepted.every((child, i) => child === node.children[i])
      && (!content || content.length === node.content.length && content.every((item, i) => item === node.content[i]));
    const result = unchanged ? node : { ...node, ...(content ? { content } : {}), namespace, children: accepted, attributes };
    streamed?.complete?.(node, result);
    return result;
  }
  return await visit(root, "START", []) ?? { ...root, children: [] };
}
function invalid(message: string): never { throw new SsconvertError("io", `E Invalid XLSX: ${message}`); }
function limit(message: string): never { throw new SsconvertError("resource-limit", `ssconvert XLSX ${message} limit exceeded`); }
function children(node: XmlElement | undefined, name: string): XmlElement[] {
  return node?.children.filter(item => item.localName === name) ?? [];
}
function child(node: XmlElement | undefined, name: string): XmlElement | undefined { return children(node, name)[0]; }
function attr(node: XmlElement | undefined, name: string, namespace = ""): string | undefined {
  return node?.attributes.find(item => item.localName === name && item.namespace === namespace)?.value;
}
function number(value: string | undefined, fallback = 0): number {
  if (value === undefined) return fallback;
  const result = Number(value); if (!Number.isFinite(result)) invalid(`invalid number '${value}'`); return result;
}
function integer(value: string | undefined, fallback = 0): number {
  const result = number(value, fallback); if (!Number.isSafeInteger(result) || result < 0) invalid("invalid nonnegative integer"); return result;
}
/** Later column declarations override earlier ones, including missing style IDs.
 * Resolve each XLSX column at most once with a fixed-size successor index.
 * The original XML remains available for axis metadata and diagnostics. */
function columnStyleIndex(source: XmlElement, charge: (amount: number) => void): Float64Array | undefined {
  const declarations = child(source, "cols")?.children ?? [];
  let styled = false;
  // Preserve declaration-order validation before traversing overrides backwards.
  for (const node of declarations) {
    if (node.localName !== "col" || attr(node, "style") === undefined) continue;
    charge(1);
    integer(attr(node, "min")); integer(attr(node, "max")); integer(attr(node, "style"));
    styled = true;
  }
  if (!styled) return undefined;
  const columns = 16384;
  charge(columns + 1);
  const styles = new Float64Array(columns).fill(-1);
  const next = new Uint16Array(columns + 1);
  for (let column = 0; column <= columns; column++) next[column] = column;
  function unresolved(column: number): number {
    while (next[column] !== column) {
      next[column] = next[next[column]!]!;
      column = next[column]!;
    }
    return column;
  }
  for (let ordinal = declarations.length - 1; ordinal >= 0; ordinal--) {
    const node = declarations[ordinal]!;
    if (node.localName !== "col" || attr(node, "style") === undefined) continue;
    charge(1);
    const start = Math.min(columns, Math.max(0, integer(attr(node, "min")) - 1));
    const end = Math.min(columns, integer(attr(node, "max")));
    const style = integer(attr(node, "style"));
    for (let column = unresolved(start); column < end; column = next[column]!) {
      charge(1); styles[column] = style;
      next[column] = unresolved(column + 1);
    }
  }
  return styles;
}

function boolean(value: string | undefined): boolean { return value === "1" || value === "true"; }
function sharedStringIndex(source: string): number | undefined {
  // xlsx_relaxed_strtol accepts decimal digits with surrounding ASCII whitespace.
  const whitespace = (character: string | undefined) => character !== undefined && " \t\n\r\v\f".includes(character);
  let offset = 0;
  while (whitespace(source[offset])) offset++;
  const negative = source[offset] === "-";
  if (negative || source[offset] === "+") offset++;
  const start = offset; let value = 0;
  while (source[offset] !== undefined && source[offset]! >= "0" && source[offset]! <= "9") {
    value = value * 10 + source.charCodeAt(offset++) - 48;
    if (!Number.isSafeInteger(value)) return undefined;
  }
  if (offset === start || negative && value !== 0) return undefined;
  while (whitespace(source[offset])) offset++;
  return offset === source.length ? value : undefined;
}
function zipLimits(context: CapabilityContext): ZipLimits {
  return { maxArchiveBytes: Math.min(context.limits.inputBytes, context.limits.compressedBytes ?? context.limits.inputBytes), maxEntryBytes: Math.min(context.limits.inputBytes, context.limits.inflatedBytes ?? context.limits.inputBytes),
    maxTotalBytes: Math.min(context.limits.inputBytes, context.limits.inflatedBytes ?? context.limits.inputBytes), maxMembers: context.limits.zipEntries ?? context.limits.workbookNodes ?? Infinity,
    maxPathBytes: Infinity, maxDepth: context.limits.xmlDepth ?? Infinity, maxPaxBytes: context.limits.inputBytes,
    maxTextBytes: context.limits.workbookTextBytes ?? context.limits.inputBytes, chunkSize: 16384 };
}
function path(base: string, target: string): string {
  // Keep URI escapes in package identities; decode only to validate each segment.
  const components = target.startsWith("/") ? [] : base.split("/").slice(0, -1);
  for (const component of target.split("/")) {
    let decoded: string;
    try { decoded = decodeURIComponent(component); } catch { return invalid("invalid relationship URI"); }
    if (decoded.includes("/") || decoded.includes("\\") || decoded.includes(":") || decoded.includes("?") || decoded.includes("#")
      || [...decoded].some(c => c.charCodeAt(0) < 32)
      || decoded !== component && (decoded === "." || decoded === "..")) invalid("invalid internal relationship target");
    if (component === "..") { if (!components.length) invalid("relationship escapes package"); components.pop(); }
    else if (component && component !== ".") components.push(component);
  }
  if (!components.length) invalid("empty relationship target");
  return components.join("/");
}
interface Relationship { readonly id: string; readonly type: string; readonly target: string; readonly external: boolean; }

async function openPackage(bytes: Uint8Array | RangeSource, context: CapabilityContext) {
  context.signal.throwIfAborted();
  const bounds = zipLimits(context); const zip = createZipCodec(undefined, { rejectDuplicateNames: true, zip64: true });
  let source: ZipSource | undefined;
  if (!(bytes instanceof Uint8Array)) {
    const read = bytes.read.bind(bytes);
    source = ownedRangeSource({ size: bytes.size, async read(position, maximum, options) {
      try { return await read(position, maximum, options); }
      catch (error) { throw new ZipStorageFailure(error); }
    } }, context.signal, () => context.signal.throwIfAborted(), context.own);
  }
  const admit = (entry: ZipEntry | ZipStreamEntry) => {
    const compressedSize = "compressedSize" in entry ? entry.compressedSize : entry.data.length;
    if (entry.size > (context.limits.zipRatio ?? Infinity) * Math.max(1, compressedSize)) limit("ZIP ratio");
    if (entry.directory) return false;
    if (entry.symlink || path("", entry.name) !== entry.name) invalid("noncanonical package member");
    return true;
  };
  let entries: { get(name: string): ZipEntry | ZipStreamEntry | undefined | Promise<ZipStreamEntry | undefined> };
  let close = async () => {};
  if (source && context.createWorkingStorage) {
    const stored = createStoredZipEntries(context.createWorkingStorage.bind(context), source);
    close = stored.close;
    try {
      await zip.readZipArchive(source, bounds, context.signal, {
        storage: stored.storage, async onEntry(entry) { if (admit(entry)) await stored.set(entry); }
      });
    } catch (error) { await close(); throw error; }
    entries = stored;
  } else {
    const archive = source ? await zip.readZipArchive(source, bounds, context.signal) :
      await zip.readZipArchive(bytes as Uint8Array, bounds, context.signal);
    const retained = new Map<string, ZipEntry | ZipStreamEntry>();
    for (const entry of archive.entries) if (admit(entry)) retained.set(entry.name, entry);
    entries = retained;
  }
  let decodedBytes = 0, nodes = 0, textBytes = 0, chartImageBytes = 0;
  let packageWork = 0;
  const maximumWork = context.limits.workbookWork ?? Infinity;
  function charge(amount: number): void {
    context.signal.throwIfAborted();
    if (amount > maximumWork - packageWork) limit("work"); packageWork += amount;
  }
  const documents = new Map<string, { root: XmlElement; restore?: (root: XmlElement) => Promise<XmlElement>; restored?: XmlElement }>();
  async function document(name: string, streamElements?: XmlStreamLimits["streamElements"] | "vml", restore?: (root: XmlElement) => Promise<XmlElement>): Promise<XmlElement> {
    context.signal.throwIfAborted();
    const key = streamElements === "vml" ? "vml:" + name : name;
    const cached = documents.get(key);
    if (cached) {
      if (!streamElements && cached.restore) return cached.restored ??= await cached.restore(cached.root);
      return cached.root;
    }
    const entry = await entries.get(name); if (!entry) return invalid(`missing part '${name}'`);
    const xmlLimits = { ...(streamElements && streamElements !== "vml" ? { streamElements } : {}), expectedEncoding: "UTF-8" as "UTF-8" | "UTF-16LE" | "UTF-16BE",
      maxDepth: context.limits.xmlDepth ?? Infinity,
      maxNodes: (context.limits.workbookNodes ?? Infinity) - nodes,
      maxAttributes: context.limits.workbookNodes ?? Infinity, maxTextLength: bounds.maxTextBytes,
      onElement() { nodes++; charge(1); } };
    async function* text() {
      const prefix = new Uint8Array(2); let length = 0, decoder: TextDecoder | undefined;
      for await (const bytes of zip.decodeZipEntry(entry!, bounds, context.signal)) {
        if (bytes.length > bounds.maxTotalBytes - decodedBytes) limit("decoded bytes");
        decodedBytes += bytes.length;
        if (bytes.length > (context.limits.workbookTextBytes ?? bounds.maxTotalBytes) - textBytes) limit("XML text");
        textBytes += bytes.length;
        let offset = 0;
        if (!decoder) {
          while (length < 2 && offset < bytes.length) prefix[length++] = bytes[offset++]!;
          if (length < 2) continue;
          if (prefix[0] === 255 && prefix[1] === 254 || prefix[0] === 60 && prefix[1] === 0) xmlLimits.expectedEncoding = "UTF-16LE";
          if (prefix[0] === 254 && prefix[1] === 255 || prefix[0] === 0 && prefix[1] === 60) xmlLimits.expectedEncoding = "UTF-16BE";
          decoder = new TextDecoder(xmlLimits.expectedEncoding, { fatal: true });
          yield decoder.decode(prefix, { stream: true });
        }
        yield decoder.decode(bytes.subarray(offset), { stream: true });
      }
      yield decoder ? decoder.decode() : new TextDecoder("UTF-8", { fatal: true }).decode(prefix.subarray(0, length));
    }
    let parserWork = 0, pendingUnits = 0;
    const result = await parseXmlStream(streamElements === "vml" ? normalizeVml(text()) : text(), xmlLimits, async units => {
      // Admit both normalization and tokenization, independently of ZIP/range
      // chunk boundaries. Node construction is charged by onElement above.
      pendingUnits += units * (streamElements === "vml" ? 3 : 2);
      charge(Math.floor(pendingUnits / 512)); pendingUnits %= 512;
      if (units && ++parserWork % 64 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
    });
    if (pendingUnits) charge(1);
    documents.set(key, { root: result, ...(streamElements && restore ? { restore } : {}) }); return result;
  }

  async function relations(base: string): Promise<readonly Relationship[]> {
    const slash = base.lastIndexOf("/");
    const name = base ? base.slice(0, slash + 1) + "_rels/" + base.slice(slash + 1) + ".rels" : "_rels/.rels";
    if (!await entries.get(name)) return [];
    const root = await document(name);
    if (root.localName !== "Relationships" || root.namespace !== packageRelationships) invalid("invalid relationships root");
    const result: Relationship[] = []; const ids = new Set<string>();
    for (const item of root.children) {
      if (item.localName !== "Relationship" || item.namespace !== packageRelationships) continue;
      const id = attr(item, "Id"), type = attr(item, "Type"), target = attr(item, "Target");
      if (!id || !type || !target || ids.has(id)) invalid("invalid or duplicate relationship"); ids.add(id);
      const external = attr(item, "TargetMode") === "External";
      const normalizedType = type.startsWith(strictRelationships + "/") ? relationships + type.slice(strictRelationships.length) : type;
      // A hyperlink fragment navigates within the workbook; it is not a package-part path.
      const fragment = normalizedType === relationships + "/hyperlink" && target.startsWith("#");
      let resolved = external || fragment ? target : path(base, target);
      // Some producers store decoded Unicode/space names instead of the URI spelling.
      if (!external && !fragment && resolved.includes("%") && !await entries.get(resolved)) resolved = decodeURIComponent(resolved);
      result.push({ id, type: normalizedType, target: resolved, external });
    }
    return result;
  }
  async function chartImages(base: string, root: XmlElement): Promise<Record<string, string>> {
    const images: Record<string, string> = Object.create(null);
    const pending = [root], ids = new Set<string>();
    while (pending.length) {
      charge(1);
      const node = pending.pop()!;
      if (node.localName === "blip") {
        const id = attr(node, "embed", relationships) ?? attr(node, "embed", strictRelationships);
        if (id) ids.add(id);
      }
      pending.push(...node.children);
    }
    if (!ids.size) return images;
    const related = new Map((await relations(base)).map(relation => [relation.id, relation]));
    const retained = new Map<string, string>();
    for (const id of ids) {
      charge(1);
      const relation = related.get(id);
      if (!relation || relation.external || relation.type !== relationships + "/image") continue;
      let hex = retained.get(relation.target);
      if (hex === undefined) {
        const entry = await entries.get(relation.target);
        if (!entry) continue;
        hex = "";
        for await (const bytes of zip.decodeZipEntry(entry, bounds, context.signal)) {
          chartImageBytes += bytes.length;
          if (chartImageBytes > 16 * 1024 * 1024) limit("chart image bytes");
          if (bytes.length > bounds.maxTotalBytes - decodedBytes) limit("decoded bytes");
          decodedBytes += bytes.length;
          if (bytes.length * 2 > (context.limits.workbookTextBytes ?? bounds.maxTotalBytes) - textBytes) limit("chart images");
          textBytes += bytes.length * 2;
          charge(bytes.length * 2);
          for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
        }
        retained.set(relation.target, hex);
      }
      images[id] = hex;
    }
    return images;
  }
  async function binary(name: string): Promise<Uint8Array> {
    const entry = await entries.get(name); if (!entry) return invalid(`missing part '${name}'`);
    if (entry.size > bounds.maxTotalBytes - decodedBytes) limit("decoded bytes");
    const result = new Uint8Array(entry.size); let offset = 0;
    for await (const bytes of zip.decodeZipEntry(entry, bounds, context.signal)) {
      if (bytes.length > result.length - offset || bytes.length > bounds.maxTotalBytes - decodedBytes) limit("decoded bytes");
      result.set(bytes, offset); offset += bytes.length; decodedBytes += bytes.length; charge(Math.ceil(bytes.length / 512));
    }
    if (offset !== result.length) invalid(`truncated binary part '${name}'`);
    return result;
  }
  return { entries, document, binary, relations, chartImages, charge, close };
}
function translateFailure(error: unknown, context: CapabilityContext): never {
  context.signal.throwIfAborted();
  if (error instanceof ZipStorageFailure) throw error.cause;
  if (error instanceof SyntaxError && error.message === "Invalid XML: DTD and entity declarations are forbidden")
    throw new SsconvertError("capability-denied", "ssconvert host denies XML DTD and entity declarations");
  if (error instanceof SsconvertError) throw error;
  if (error instanceof XmlLimitError || error instanceof CodecError && error.code === "resource-limit") limit("package");
  return invalid(error instanceof Error ? error.message : "invalid package");
}
export function probeXlsx(bytes: Uint8Array | RangeSource, context: CapabilityContext): Promise<boolean>;
export function probeXlsx(bytes: RangeSource, context: CapabilityContext, retain: true): Promise<false | {
  readSource(): Promise<Workbook>;
  readWorkbookSource(): Promise<Workbook | WorkbookSource>;
}>;
export async function probeXlsx(bytes: Uint8Array | RangeSource, context: CapabilityContext, retain = false) {
  // Native xlsx_file_probe checks member existence, without parsing workbook XML.
  try {
    const opc = await openPackage(bytes, context);
    let retained: typeof opc | undefined;
    let admitted = false;
    try {
      if (await opc.entries.get("xl/workbook.xml") === undefined && await opc.entries.get("xl/workbook.bin") === undefined) return false;
      if (!retain) return true;
      retained = opc;
      context.own(async () => {
        const pending = retained;
        retained = undefined;
        await pending?.close();
      });
      function take() {
        context.signal.throwIfAborted();
        if (!retained) throw new SsconvertError("invalid-request", "XLSX probe reader is closed");
        const opened = retained;
        retained = undefined;
        return opened;
      }
      admitted = true;
      return {
        readSource: async () => readXlsxPackage(take(), context),
        readWorkbookSource: async () => readXlsxPackage(take(), context, true)
      };
    } finally { if (!admitted) { retained = undefined; await opc.close(); } }
  }
  catch (error) {
    context.signal.throwIfAborted();
    if (error instanceof CodecError && error.code === "invalid-package" || error instanceof SsconvertError && error.code === "io") return false;
    return translateFailure(error, context);
  }
}
function rootIs(root: XmlElement, name: string): void {
  if (root.localName !== name || !spreadsheetNamespaces.has(root.namespace)) invalid(`unsupported ${name} namespace`);
}
function range(source: string | undefined): Range {
  if (!source) return invalid("missing range");
  const endpoints = source.split(":"); const first = parseA1(endpoints[0]!), last = parseA1(endpoints[1] ?? endpoints[0]!);
  if (endpoints.length > 2 || !first || !last || first.row > last.row || first.column > last.column
    || last.row >= 1048576 || last.column >= 16384) invalid("invalid cell range");
  return { startRow: first.row, startColumn: first.column, endRow: last.row, endColumn: last.column };
}
function data(node: XmlElement): ImportedValue {
  // Revision identities have no table or filtering semantics in a rewritten package.
  // Ignorable only declares optional namespaces; unsupported attributes and children
  // still pass through to the writer, which rejects their semantics.
  const attributes = node.attributes.filter(a => a.namespace !== "http://www.w3.org/2000/xmlns/"
    && !(spreadsheetNamespaces.has(node.namespace) && (
      ["autoFilter", "table"].includes(node.localName) && a.localName === "uid" && a.namespace === "http://schemas.microsoft.com/office/spreadsheetml/2014/revision"
      || node.localName === "tableColumn" && a.localName === "uid" && a.namespace === "http://schemas.microsoft.com/office/spreadsheetml/2016/revision3"
      || node.localName === "table" && a.localName === "Ignorable" && a.namespace === "http://schemas.openxmlformats.org/markup-compatibility/2006")));
  const qualified = attributes.filter(a => a.namespace);
  return { name: node.localName, namespace: node.namespace, attributes: Object.fromEntries(attributes.map(a => [a.name, a.value])),
    ...(qualified.length ? { attributeNamespaces: Object.fromEntries(qualified.map(a => [a.name, a.namespace])) } : {}),
    text: node.text, children: node.children.map(data) };
}
function record(node: XmlElement, source: string): UnsupportedRecord {
  return { source, kind: node.localName, disposition: "retained", data: data(node) };
}
function formula(source: string, sheet: string, row: number, column: number, context: CapabilityContext, arrayStringLiterals = false, externalLinks: ReadonlyMap<string, string | undefined> = new Map()): string {
  const parsed = parseExpression("=" + source, { maximumDepth: context.limits.formulaDepth, grammar: excelGrammar, position: { sheet, row, column }, arrayStringLiterals, signal: context.signal,
    maximumLength: context.limits.workbookTextBytes ?? context.limits.inputBytes, maximumNodes: context.limits.workbookNodes ?? Infinity });
  if (!parsed.ok) return "=" + source;
  const document = { ...parsed.document, root: resolveExternalLinks(parsed.document.root, externalLinks, context.signal) };
  let simpleSheets = true;
  visitFormula(document.root, node => {
    if (node.kind !== "reference") return;
    for (const name of [node.first.sheet, node.last?.sheet, node.first.workbook]) if (name !== undefined
      && (!name || [...name].some(c => !(c >= "A" && c <= "Z" || c >= "a" && c <= "z" || c >= "0" && c <= "9")))) simpleSheets = false;
  });
  return serializeExpression(document, simpleSheets ? { ...gnumericGrammar, unquotedSheets: true } : gnumericGrammar, false, true);
}
type StoredWorksheetAxes = { indexes: ReturnType<ReturnType<typeof createWorksheetIndexes>["sheet"]>; defaultRowHeight: number };
async function* storedAxisRecords(source: StoredWorksheetAxes, kind: "rows" | "columns"): AsyncGenerator<AxisMetadata> {
  for await (const metadata of source.indexes[kind].values()) {
    const height = kind === "rows" ? await source.indexes.heights.get(metadata.index) : undefined;
    yield metadata.sizePoints === undefined && height !== undefined && height !== source.defaultRowHeight
      ? { ...metadata, sizePoints: height, style: { ...metadata.style, xlsxCustomHeight: false, ...(styleRecord(metadata.style) ? {} : { gnumeric: gnode("RowInfo", { HardSize: 0 }) }) } } : metadata;
  }
}

export function readXlsx(bytes: Uint8Array | RangeSource, context: CapabilityContext): Promise<Workbook>;
export function readXlsx(bytes: Uint8Array | RangeSource, context: CapabilityContext, sourceMode: true): Promise<Workbook | WorkbookSource>;
export async function readXlsx(bytes: Uint8Array | RangeSource, context: CapabilityContext, sourceMode = false): Promise<Workbook | WorkbookSource> {
  try {
    const opc = await openPackage(bytes, context);
    return sourceMode ? await readXlsxPackage(opc, context, true) : await readXlsxPackage(opc, context);
  } catch (error) { return translateFailure(error, context); }
}

function readXlsxPackage(opc: Awaited<ReturnType<typeof openPackage>>, context: CapabilityContext): Promise<Workbook>;
function readXlsxPackage(opc: Awaited<ReturnType<typeof openPackage>>, context: CapabilityContext, sourceMode: true): Promise<Workbook | WorkbookSource>;
async function readXlsxPackage(opc: Awaited<ReturnType<typeof openPackage>>, context: CapabilityContext, sourceMode = false): Promise<Workbook | WorkbookSource> {
  try {
    context.signal.throwIfAborted();
    const rootRelations = await opc.relations("");
    const workbookRelation = rootRelations.find(r => r.type === relationships + "/officeDocument");
    if (!workbookRelation || workbookRelation.external) throw new SsconvertError("io", "E No workbook stream found.");
    const workbookPath = workbookRelation.target;
    if (workbookPath.endsWith(".bin")) return await readXlsb(opc, workbookPath, context);
    let workbook = await opc.document(workbookPath);
    if (workbook.localName !== "workbook" || !spreadsheetNamespaces.has(workbook.namespace)) return { sheets: [] };
    const workbookRelations = await opc.relations(workbookPath);
    opc.charge(workbookRelations.length);
    if (workbookRelations.some(relation => relation.type === relationships + "/revisionHeaders"
      || relation.type === relationships + "/userNames")) {
      await context.diagnostic?.({ code: "xlsx-revision-loss", severity: "warning",
        message: "XLSX conversion does not preserve tracked-change history" });
    }
    if (workbookRelations.some(relation => relation.type === relationships + "/powerPivotData")) {
      await context.diagnostic?.({ code: "xlsx-power-pivot-loss", severity: "warning",
        message: "Unsupported XLSX Power Pivot data model: conversion would lose embedded table data" });
    }
    if (workbookRelations.some(relation => relation.type === relationships + "/xmlMaps")) {
      await context.diagnostic?.({ code: "xlsx-mapping-loss", severity: "warning",
        message: "Unsupported XLSX XML mappings: conversion would lose schemas and mapped-cell bindings" });
    }
    const related = async (type: string, streamElements?: XmlStreamLimits["streamElements"]): Promise<XmlElement | undefined> => {
      const relation = workbookRelations.find(r => r.type === relationships + "/" + type);
      if (!relation) return undefined; if (relation.external) invalid(`external ${type} part`);
      return opc.document(relation.target, streamElements);
    };
    const storedStrings = context.createWorkingStorage ? createSharedStringStorage(context, namespace => spreadsheetNamespaces.has(namespace)) : undefined;
    const stringRelation = workbookRelations.find(relation => relation.type === relationships + "/sharedStrings");
    // A part used in another role may also be retained as opaque workbook metadata.
    // Keep that role's XML tree; its decoded shared-string values still use storage.
    const sharedRole = (relation: Relationship) => relation.target === stringRelation?.target && relation.type !== stringRelation?.type;
    const retainedStrings = workbookRelations.some(sharedRole) || rootRelations.some(sharedRole);
    let stringRoot = await related("sharedStrings", retainedStrings ? undefined : storedStrings?.streamElements); if (stringRoot) rootIs(stringRoot, "sst");
    if (stringRoot) stringRoot = await recognize(stringRoot, "xlsx_shared_strings_dtd", context, storedStrings);
    let theme = await related("theme"); if (theme) theme = await recognize(theme, "xlsx_theme_dtd", context);
    let styleRoot = await related("styles"); if (styleRoot) styleRoot = await recognize(styleRoot, "xlsx_styles_dtd", context);
    if (storedStrings) await storedStrings.decode();
    const strings = storedStrings ?? children(stringRoot, "si").map(node => readXlsxString(node, context));
    const { cells: cellStyles, normal } = await readXlsxStyles(styleRoot, theme, context);
    const normalFont = metadataNode(normal?.style.gnumeric, amount => opc.charge(amount ?? 1))?.children.find(node => node.name === "Font");
    const xlsxColumnWidthPoints = columnWidthPoints(normalFont?.text || "Sans", Number(normalFont?.attributes.Unit ?? 10));
    workbook = await recognize(workbook, "xlsx_workbook_dtd", context);
    const date1904 = boolean(attr(child(workbook, "workbookPr"), "date1904")) || attr(child(workbook, "workbookPr"), "date1904") === "on";
    const workbookRecords: UnsupportedRecord[] = children(workbook, "workbookProtection").map(node => record(node, workbookPath));
    for (const relation of workbookRelations) {
      if (relation.type === relationships + "/powerPivotData" || relation.type === relationships + "/xmlMaps") {
        workbookRecords.push({ source: relation.target, kind: relation.type === relationships + "/xmlMaps" ? "MapInfo" : "powerPivotData", disposition: "dropped" });
      }
      if (relation.type === "http://schemas.microsoft.com/office/2006/relationships/vbaProject"
        && !relation.external && await opc.entries.get(relation.target)) {
        workbookRecords.push({ source: relation.target, kind: "VBA project", disposition: "dropped" });
      }
    }
    for (const relation of workbookRelations.filter(r => r.type === threadedRelationships + "person")) {
      if (relation.external) invalid("external threaded comment person part");
      if ((await opc.relations(relation.target)).length)
        throw new SsconvertError("unsupported-feature", "Unsupported XLSX threaded comment person relationships");
      const node = await opc.document(relation.target);
      if (node.namespace !== threadedNamespace || node.localName !== "personList") invalid("threaded comment person part");
      workbookRecords.push({ source: relation.target, kind: "personList", disposition: "retained", data: readXlsxCellMetadata(node) });
    }
    const cellMetadata = await related("sheetMetadata");
    if (cellMetadata) {
      rootIs(cellMetadata, "metadata");
      const metadataPath = workbookRelations.find(r => r.type === relationships + "/sheetMetadata")!.target;
      if ((await opc.relations(metadataPath)).length)
        throw new SsconvertError("unsupported-feature", "Unsupported XLSX metadata relationships: conversion would lose metadata dependencies");
      workbookRecords.push({ source: metadataPath,
        kind: "metadata", disposition: "retained", data: readXlsxCellMetadata(cellMetadata) });
      for (const part of xlsxRichValueParts) {
        const relation = workbookRelations.find(r => r.type === part.relationship);
        if (!relation) continue;
        if (relation.external) invalid(`external ${part.kind} part`);
        if ((await opc.relations(relation.target)).length)
          throw new SsconvertError("unsupported-feature", `Unsupported XLSX ${part.kind} relationships: conversion would lose metadata dependencies`);
        workbookRecords.push({ source: relation.target, kind: part.kind, disposition: "retained",
          data: readXlsxCellMetadata(await opc.document(relation.target)) });
      }
    }
    const dynamicArrays = readXlsxDynamicArrays(cellMetadata, amount => opc.charge(amount));
    const richErrors = readXlsxRichErrors(workbookRecords, amount => opc.charge(amount ?? 1));
    const differentialStyles = child(styleRoot, "dxfs");
    if (differentialStyles) workbookRecords.push(record(differentialStyles, workbookRelations.find(relation => relation.type === relationships + "/styles")!.target));
    const tableStyles = child(styleRoot, "tableStyles");
    if (tableStyles && children(tableStyles, "tableStyle").length) workbookRecords.push(record(tableStyles, workbookRelations.find(relation => relation.type === relationships + "/styles")!.target));
    workbookRecords.push(...await readXlsxPivots(workbook, workbookRelations, opc, styleRoot, context));
    for (const type of ["theme", "externalLink"]) {
      for (const relation of workbookRelations.filter(r => r.type === relationships + "/" + type && !r.external))
        workbookRecords.push(record(await opc.document(relation.target), relation.target));
    }
    const externalLinks = new Map<string, string | undefined>();
    const externalDefinitions = new Map<string, { target: string; node: XmlElement }>();
    for (const reference of children(child(workbook, "externalReferences"), "externalReference")) {
      opc.charge(workbookRelations.length + 1);
      const id = attr(reference, "id", relationships);
      const relation = workbookRelations.find(item => item.id === id && item.type === relationships + "/externalLink" && !item.external);
      let target: string | undefined;
      if (relation) {
        const link = await opc.document(relation.target); rootIs(link, "externalLink");
        const book = child(link, "externalBook"), targetId = attr(book, "id", relationships);
        if (targetId !== undefined) {
          const relations = await opc.relations(relation.target);
          opc.charge(relations.length);
          target = relations.find(item => item.id === targetId && item.type === relationships + "/externalLinkPath" && item.external)?.target;
          if (target !== undefined) externalDefinitions.set(relation.target, { target, node: link });
        }
      }
      externalLinks.set(String(externalLinks.size + 1), target);
    }
    for (const [source, link] of externalDefinitions) {
      const externalBook = child(link.node, "externalBook");
      const sheets = children(child(externalBook, "sheetNames"), "sheetName").map(node => decodeXlsxString(attr(node, "val") ?? ""));
      const names: ImportedValue[] = [];
      for (const node of children(child(externalBook, "definedNames"), "definedName")) {
        const name = attr(node, "name"), refersTo = attr(node, "refersTo"), scope = attr(node, "sheetId");
        if (!name || !refersTo) continue;
        const index = scope === undefined ? undefined : Number(scope);
        if (index !== undefined && (!scope?.trim() || !Number.isSafeInteger(index) || index < 0 || index >= sheets.length)) continue;
        const sheet = index === undefined ? undefined : sheets[index];
        const expression = formula(decodeXlsxString(refersTo), sheet ?? sheets[0] ?? "", 0, 0, context, false, externalLinks);
        opc.charge(name.length + expression.length + (sheet?.length ?? 0) + 1);
        names.push({ name: decodeXlsxString(name), expression, ...(sheet === undefined ? {} : { sheet }) });
      }
      opc.charge(workbookRecords.length);
      const index = workbookRecords.findIndex(record => record.source === source && record.kind === "externalLink"), retained = workbookRecords[index];
      if (retained?.data && typeof retained.data === "object" && !Array.isArray(retained.data))
        workbookRecords[index] = { ...retained, data: { ...retained.data, externalNameDefinitions: { workbook: link.target, sheets, names } } };
    }
    const uniqueSheets = new Map<string, XmlElement>();
    for (const node of children(child(workbook, "sheets"), "sheet")) {
      const name = attr(node, "name");
      if (name === undefined) { await context.diagnostic?.({ code: "xlsx-sheet", severity: "warning", message: "Ignoring a sheet without a name" }); continue; }
      uniqueSheets.set(name, node);
    }
    const sheetNodes = [...uniqueSheets.values()];
    if (sheetNodes.length > context.limits.sheets) limit("sheets");
    const storedRows = context.createWorkingStorage ? createWorksheetStorage(context, namespace => spreadsheetNamespaces.has(namespace)) : undefined;
    const storedIndexes = context.createWorkingStorage ? createWorksheetIndexes(context) : undefined;
    const storedCells = context.createWorkingStorage ? createXlsxCellStorage(context) : undefined;
    let sourceEligible = sourceMode && !!storedCells;
    const deferredAxes = sourceMode && !!storedIndexes;
    const axisSources: StoredWorksheetAxes[] = [];
    let cellCount = 0;
    const sheets: Sheet[] = [];
    for (const sheetNode of sheetNodes) {
      context.signal.throwIfAborted();
      const name = attr(sheetNode, "name") ?? "Sheet" + (sheets.length + 1), id = "sheet-" + (sheets.length + 1);
      const relation = workbookRelations.find(r => r.id === attr(sheetNode, "id", relationships));
      if (!relation || relation.external) invalid("missing worksheet relationship");
      if (relation.type === relationships + "/chartsheet") {
        const source = await opc.document(relation.target);
        const drawingId = attr(child(source, "drawing"), "id", relationships);
        const drawingRelation = (await opc.relations(relation.target)).find(r => r.id === drawingId && !r.external && r.type === relationships + "/drawing");
        if (drawingRelation) {
          const drawing = await opc.document(drawingRelation.target);
          const anchors = children(drawing, "absoluteAnchor");
          const reference = child(child(child(anchors[0], "graphicFrame"), "graphic"), "graphicData");
          const chartId = attr(child(reference, "chart"), "id", relationships);
          const chartRelation = (await opc.relations(drawingRelation.target)).find(r => r.id === chartId && !r.external && r.type === relationships + "/chart");
          if (anchors.length === 1 && drawing.children.length === 1 && chartRelation && !(await opc.relations(chartRelation.target)).length) {
            const chart = await opc.document(chartRelation.target);
            const width = Number(attr(child(anchors[0], "ext"), "cx")) / 12700;
            const height = Number(attr(child(anchors[0], "ext"), "cy")) / 12700;
            if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0 && child(child(chart, "chart"), "plotArea")) {
              sheets.push({ id, name, cells: [], rows: [], columns: [], visibility: attr(sheetNode, "state") === "hidden" ? "hidden" : attr(sheetNode, "state") === "veryHidden" ? "very-hidden" : "visible",
                unsupportedRecords: [{ source: relation.target, kind: "chart-sheet", disposition: "retained", data: { xml: data(chart), width, height } }] });
              if (deferredAxes) axisSources.push({ indexes: storedIndexes!.sheet(), defaultRowHeight: 15 });
              continue;
            }
          }
        }
      }
      if (relation.type !== relationships + "/worksheet") {
        const visibility = attr(sheetNode, "state");
        workbookRecords.push({ source: relation.target, kind: "non-worksheet", disposition: "dropped",
          ...(visibility === "hidden" || visibility === "veryHidden" ? { data: { visibility } } : {}) }); continue;
      }
      let source = await opc.document(relation.target, storedRows?.streamElements, storedRows?.restore); rootIs(source, "worksheet");
      const sheetRelations = await opc.relations(relation.target);
      if (sheetRelations.some(part => part.type === relationships + "/tableSingleCells")) {
        await context.diagnostic?.({ code: "xlsx-mapping-loss", severity: "warning",
          message: "Unsupported XLSX XML mappings: conversion would lose mapped-cell bindings" });
      }
      if (sheetRelations.some(part => part.type === relationships + "/oleObject" || part.type === relationships + "/package")
        || source.children.some(node => spreadsheetNamespaces.has(node.namespace) && node.localName === "oleObjects")) {
        await context.diagnostic?.({ code: "xlsx-embedded-object-loss", severity: "warning",
          message: "Unsupported XLSX embedded objects: conversion would lose attached files and worksheet anchors" });
      }
      const controls = await readXlsxControls(source, sheetRelations, opc, context);
      const pivots = await readXlsxPivots(source, sheetRelations, opc, styleRoot, context);
      if (controls) source = { ...source, children: source.children.filter(node => !controls.elements.includes(node) || ["drawing", "legacyDrawing"].includes(node.localName)) };
      source = await recognize(source, "xlsx_sheet_dtd", context, storedRows);
      const cells = storedCells?.sheet(sheets.length) ?? new Map<number, Cell>();
      const rows: AxisMetadata[] = [], columns: AxisMetadata[] = [], groups: FormulaGroup[] = [];
      const indexes = storedIndexes?.sheet();
      const cellIndexes = indexes?.cells ?? new Map<number, number>();
      const arrayGroups = new Map<string, FormulaGroup>();
      const shared = indexes?.shared ?? new Map<string, XlsxSharedFormula>();
      const columnStyles = columnStyleIndex(source, opc.charge);
      const inheritedRegions: ImportedValue[] = [];
      // Retain defaults as runs: the print consumer clips these to selected pages.
      if (columnStyles) for (let start = 0; start < columnStyles.length;) {
        opc.charge(1);
        let end = start + 1;
        while (end < columnStyles.length && columnStyles[end] === columnStyles[start]) { opc.charge(1); end++; }
        const style = cellStyles[columnStyles[start]!]?.style?.gnumeric;
        if (style) inheritedRegions.push(gnode("StyleRegion", { startCol: start, endCol: end - 1, startRow: 0, endRow: 1048575 }, [style]));
        start = end;
      }
      const rowState = indexes?.rows ?? new Map<number, AxisMetadata>();
      const allocatedRowHeights = indexes?.heights ?? new Map<number, number>();
      const dimensions: Record<string, ImportedValue> = {};
      let defaultRowHeight = 12.75;
      let expandedRows = 0, nextRow = 0, importWork = 0;
      async function allocateRow(index: number) {
        opc.charge(1);
        if ((await allocatedRowHeights.get(index)) !== undefined) return;
        if ((await rowState.get(index)) === undefined) {
          if (++expandedRows > (context.limits.workbookNodes ?? Infinity)) limit("row metadata");
          await rowState.set(index, { index });
        }
        await allocatedRowHeights.set(index, defaultRowHeight);
      }
      for (const section of source.children) {
        if (!spreadsheetNamespaces.has(section.namespace)) continue;
        if (section.localName === "sheetFormatPr") {
          const width = attr(section, "defaultColWidth"), base = attr(section, "baseColWidth"), height = attr(section, "defaultRowHeight");
          for (const value of [width, base, height]) if (value !== undefined && number(value) < 0) invalid("negative default dimension");
          if (width !== undefined && number(width) > 0) dimensions.defaultColumnWidth = number(width) * xlsxColumnWidthPoints;
          else if (base !== undefined && number(base) > 0) dimensions.defaultColumnWidth = number(base) * xlsxColumnWidthPoints + 3.75;
          if (height !== undefined && number(height) > 0) dimensions.defaultRowHeight = defaultRowHeight = number(height);
          continue;
        }
        if (section.localName !== "sheetData") continue;
        for await (const row of storedRows ? storedRows.rows(section) : children(section, "row")) {
          if (++importWork % 256 === 0) { await yieldEventLoop(); context.signal.throwIfAborted(); }
          const rowIndex = attr(row, "r") === undefined ? nextRow : integer(attr(row, "r")) - 1;
          if (rowIndex < 0 || rowIndex >= 1048576) invalid("invalid row"); nextRow = rowIndex + 1;
          if (boolean(attr(row, "customFormat")) && attr(row, "s") !== undefined) {
            const style = cellStyles[integer(attr(row, "s"))]?.style?.gnumeric;
            if (style) inheritedRegions.push(gnode("StyleRegion", { startCol: 0, endCol: 16383, startRow: rowIndex, endRow: rowIndex }, [style]));
          }
          const height = attr(row, "ht") === undefined ? undefined : number(attr(row, "ht"));
          if (++expandedRows > (context.limits.workbookNodes ?? Infinity)) limit("row metadata");
          opc.charge(1);
          let metadata: AxisMetadata = await rowState.get(rowIndex) ?? { index: rowIndex, hidden: false, outlineLevel: 0, collapsed: false };
          if (height !== undefined && height > 0) metadata = { ...metadata, sizePoints: height,
            style: { ...metadata.style, xlsxCustomHeight: boolean(attr(row, "customHeight")),
              ...(styleRecord(metadata.style) ? {} : { gnumeric: gnode("RowInfo", { HardSize: boolean(attr(row, "customHeight")) ? 1 : 0 }) }) } };
          if (boolean(attr(row, "customFormat")) && attr(row, "s") !== undefined) {
            const rowStyle = cellStyles[integer(attr(row, "s"))];
            const inherited = styleRecord(rowStyle?.style);
            if (inherited) metadata = { ...metadata, style: { ...metadata.style, gnumeric: {
              ...inherited, attributes: { ...inherited.attributes, Format: rowStyle?.format ?? "General" }
            } as unknown as ImportedValue } };
          }
          if ((await allocatedRowHeights.get(rowIndex)) === undefined && (height !== undefined && height > 0 || boolean(attr(row, "hidden")) ||
            attr(row, "outlineLevel") !== undefined && integer(attr(row, "outlineLevel")) >= 0)) await allocatedRowHeights.set(rowIndex, defaultRowHeight);
          // Unlike columns, native rows change visibility before their outline.
          if (boolean(attr(row, "hidden")) && !metadata.hidden) {
            if ((metadata.outlineLevel ?? 0) > 0 && rowIndex < 1048575) {
              const adjacent = await rowState.get(rowIndex + 1);
              if (!adjacent) {
                if (++expandedRows > (context.limits.workbookNodes ?? Infinity)) limit("row metadata");
                opc.charge(1);
              }
              if ((metadata.outlineLevel ?? 0) > (adjacent?.outlineLevel ?? 0)) {
                await rowState.set(rowIndex + 1, { ...(adjacent ?? { index: rowIndex + 1 }), collapsed: true });
                if ((await allocatedRowHeights.get(rowIndex + 1)) === undefined) await allocatedRowHeights.set(rowIndex + 1, defaultRowHeight);
              }
            }
            metadata = { ...metadata, hidden: true };
          }
          const outline = attr(row, "outlineLevel"), collapsed = attr(row, "collapsed");
          if (outline !== undefined && integer(outline) >= 0) metadata = { ...metadata,
            outlineLevel: integer(outline), collapsed: boolean(collapsed) };
          else if (collapsed !== undefined) metadata = { ...metadata, collapsed: boolean(collapsed) };
          await rowState.set(rowIndex, metadata);
          let nextColumn = 0;
          for (const node of children(row, "c")) {
            if (++importWork % 256 === 0) { await yieldEventLoop(); context.signal.throwIfAborted(); }
            if (++cellCount > context.limits.cells) limit("cells"); context.signal.throwIfAborted();
            const position = attr(node, "r") ? parseA1(attr(node, "r")!) : { row: rowIndex, column: nextColumn };
            if (!position || position.row >= 1048576 || position.column >= 16384) invalid("invalid cell address"); nextColumn = position.column + 1;
            const raw = child(node, "v")?.text, type = attr(node, "t"), inline = child(node, "is");
            let value: CellValue = { kind: "blank" }, richText: readonly RichTextRun[] | undefined;
            if (type === "inlineStr") {
              if (inline) { const string = readXlsxString(inline, context); value = { kind: "string", value: string.value }; richText = string.richText; }
            }
            else if (type === "str" && raw !== undefined) value = { kind: "string", value: decodeXlsxString(raw) };
            else if (raw !== undefined && raw !== "") {
              if (type === "s") {
                const index = sharedStringIndex(raw), string = index === undefined ? undefined : Array.isArray(strings) ? strings[index] : await strings.get(index);
                if (string) { value = { kind: "string", value: string.value }; richText = string.richText; }
                else {
                  const message = `${name}!${formatA1(position.row, position.column)} : Invalid sst ref '${raw}'`;
                  await context.diagnostic?.({ code: "xlsx-shared-string", severity: "warning", message,
                    bytes: warningBytes(message + "\n", context) });
                }
              }
              else if (type === "b") value = { kind: "boolean", value: raw[0] !== "0" };
              else if (type === "e") value = { kind: "error", value: richErrors.get(attr(node, "vm") ?? "") ?? raw };
              else if (type === "d") value = { kind: "number", value: isoDateSerial(raw, date1904) };
              else {
                if (type && type !== "n") await context.diagnostic?.({ code: "xlsx-cell-type", severity: "warning",
                  message: `${name}!${formatA1(position.row, position.column)} : Unknown enum value '${type}' for attribute t` });
                const parsed = Number.parseFloat(raw);
                value = { kind: "number", value: Number.isNaN(parsed) ? 0 : parsed };
              }
            }
            opc.charge(columnStyles ? 1 : 0);
            let inheritedStyle = cellStyles[columnStyles?.[position.column] ?? -1];
            if (boolean(attr(row, "customFormat")) && attr(row, "s") !== undefined) inheritedStyle = cellStyles[integer(attr(row, "s"))];
            const styleId = attr(node, "s"), style = styleId === undefined ? inheritedStyle : cellStyles[integer(styleId)];
            // Calc distinguishes explicit cell styles from inherited styles when
            // importing rich/inline strings with hard breaks.
            const stringStyle = (type === "s" || type === "inlineStr") && styleId !== undefined && style;
            const f = child(node, "f"); let expression: string | undefined, groupId: string | undefined, arrayRange: Range | undefined;
            const openFormula = readOpenFormula(f)?.source;
            // Native Excel array strings retain their types without private annotations.
            let semantics = { ...readFormulaSemantics(f), ...(f && openFormula === undefined ? { arrayStringLiterals: true } : {}) };
            if (f) {
              sourceEligible = false;
              const kind = attr(f, "t"), si = kind === "shared" ? attr(f, "si") : undefined;
              const existing = si === undefined ? undefined : await shared.get(si), ref = attr(f, "ref");
              if (kind === "dataTable") {
                if (!ref) invalid("missing data-table range");
                arrayRange = range(ref);
                if (position.row < 1 || position.column < 1 || arrayRange.startRow !== position.row || arrayRange.startColumn !== position.column) invalid("invalid data-table anchor");
                if ((arrayRange.endRow - arrayRange.startRow + 1) * (arrayRange.endColumn - arrayRange.startColumn + 1) > context.limits.cells) limit("cells");
                expression = readDataTable(f);
                groupId = `array-${position.row}-${position.column}`;
              } else if (existing && ref === undefined) {
                // Native followers reuse the parsed definition even if they contain text.
                semantics = existing.arrayStringLiterals ? { arrayStringLiterals: true } : {};
                const parsed = parseExpression(existing.expression, { maximumDepth: context.limits.formulaDepth, position: { sheet: id, row: existing.row, column: existing.column }, ...semantics, signal: context.signal });
                if (!parsed.ok) invalid("invalid shared formula");
                expression = rewriteReferences(parsed.document, { position: { sheet: id, ...position }, translation: "copy", signal: context.signal });
                const bounds = existing.range;
                if (bounds && position.row >= bounds.startRow && position.row <= bounds.endRow &&
                  position.column >= bounds.startColumn && position.column <= bounds.endColumn) groupId = existing.id;
              } else {
                const source = decodeXlsxString(f.text);
                let start = 0;
                while (source[start] === " ") { opc.charge(1); start++; }
                if (openFormula === undefined && start === source.length) {
                  const address = formatA1(position.row, position.column);
                  const message = `${name}!${address} : At ${address}: '' Invalid expression`;
                  await context.diagnostic?.({ code: "xlsx-formula", severity: "warning", message,
                    bytes: warningBytes(message + "\n", context) });
                  expression = '=ERROR("")';
                } else expression = openFormula ?? formula(source, id, position.row, position.column, context, semantics.arrayStringLiterals, externalLinks);
                if (si !== undefined) {
                  const bounds = ref === undefined ? undefined : range(ref);
                  // Compact groups are anchored at their top-left; other definitions remain scalar.
                  if (bounds && bounds.startRow === position.row && bounds.startColumn === position.column) {
                    groupId = `shared-${si}-${cellCount}`;
                    groups.push({ id: groupId, kind: "shared", expression, range: bounds, ...semantics });
                  }
                  await shared.set(si, { expression, ...position, ...(groupId && bounds ? { id: groupId, range: bounds } : {}), ...semantics });
                } else if (kind === "array" && ref !== undefined) {
                  groupId = `array-${position.row}-${position.column}`; arrayRange = range(ref);
                }
              }
            }
            if (value.kind !== "blank" || expression !== undefined) await allocateRow(position.row);
            if (expression !== undefined) {
              opc.charge(arrayGroups.size * 4);
              const arrays = [...arrayGroups.values()];
              if (arrayRange) {
                const target = arrayRange;
                const overlaps = arrays.filter(group => group.range.startRow <= target.endRow && group.range.endRow >= target.startRow &&
                  group.range.startColumn <= target.endColumn && group.range.endColumn >= target.startColumn);
                const splits = overlaps.some(group => group.range.startRow < target.startRow || group.range.endRow > target.endRow ||
                  group.range.startColumn < target.startColumn || group.range.endColumn > target.endColumn);
                if (splits) {
                  // Native array assignment refuses partitioning, then still assigns a supplied cache.
                  expression = undefined; groupId = undefined; arrayRange = undefined;
                } else {
                  for (const group of overlaps) arrayGroups.delete(group.id);
                  opc.charge(cells.size);
                  const width = target.endColumn - target.startColumn + 1;
                  const area = (target.endRow - target.startRow + 1) * width;
                  // Small assignments use the existing coordinate index; wide sparse ranges
                  // still scan stored cells. Keep the assignment's operation charge above.
                  for (let offset = 0; offset < Math.min(area, cells.size); offset++) {
                    const index = area < cells.size ? await cellIndexes.get(
                      (target.startRow + Math.floor(offset / width)) * 16384 + target.startColumn + offset % width) : offset;
                    if (index === undefined) continue;
                    const cell = (await cells.get(index))!;
                    if (cell.row < target.startRow || cell.row > target.endRow || cell.column < target.startColumn || cell.column > target.endColumn) continue;
                    const { formula: ignoredFormula, cachedResult: ignoredCache, formulaDirty: ignoredDirty,
                      formulaGroup: ignoredGroup, arrayStringLiterals: ignoredSemantics, ...retained } = cell;
                    await cells.set(index, { ...retained, formulaGroup: groupId! });
                  }
                  arrayGroups.set(groupId!, { id: groupId!, kind: "array", expression, range: target, ...semantics,
                    ...(f && attr(f, "t") === "array" && dynamicArrays.has(String(integer(attr(node, "cm")))) ? { dynamic: true } : {}) });
                }
              } else {
                const array = arrays.find(group => group.range.startRow <= position.row && group.range.endRow >= position.row &&
                  group.range.startColumn <= position.column && group.range.endColumn >= position.column);
                if (array) {
                  if (array.range.startRow !== array.range.endRow || array.range.startColumn !== array.range.endColumn) {
                    // A scalar expression cannot replace one member of a multi-cell array.
                    if (style) {
                      const key = position.row * 16384 + position.column, index = await cellIndexes.get(key);
                      if (index === undefined) { await cellIndexes.set(key, cells.size); await cells.set(cells.size, { ...position, value: { kind: "blank" }, formulaGroup: array.id, ...style }); }
                      else await cells.set(index, { ...(await cells.get(index))!, ...style });
                    }
                    continue;
                  }
                  arrayGroups.delete(array.id);
                }
              }
            }
            if (arrayRange) for (let index = arrayRange.startRow; index <= arrayRange.endRow; index++) await allocateRow(index);
            if (type === "inlineStr" && !inline && !f && expression === undefined && style === undefined) continue;
            const hasCache = type === "inlineStr" ? inline !== undefined
              : raw !== undefined && (raw !== "" || type === "str");
            const key = position.row * 16384 + position.column, index = await cellIndexes.get(key);
            const previous = index === undefined ? undefined : await cells.get(index);
            let retained: Partial<Cell> = previous ?? {};
            const cache = hasCache ? value : previous?.value.kind === "blank" ? undefined : previous?.value;
            if (value.kind !== "blank" || hasCache) {
              const { richText: ignoredRichText, ...rest } = retained;
              retained = rest;
            }
            if (expression !== undefined) {
              const { formula: ignoredFormula, cachedResult: ignoredCache, formulaDirty: ignoredDirty,
                formulaGroup: ignoredGroup, arrayStringLiterals: ignoredSemantics, ...rest } = retained;
              retained = rest;
            }
            // A value-only record updates the existing cell without removing its expression.
            const cell: Cell = { ...(previous ? {} : cellStyles[0] ?? {}), ...retained, ...position,
              value: value.kind === "blank" && (expression === undefined || !hasCache) && previous ? previous.value : value,
              ...(expression === undefined ? previous?.formula && value.kind !== "blank" ? { cachedResult: value } : {}
                : { formula: expression, ...semantics, formulaDirty: !hasCache, ...(cache === undefined ? {} : { cachedResult: cache }) }),
              ...(f && expression === undefined && !hasCache && previous?.formula ? { formulaDirty: true } : {}),
              ...(groupId ? { formulaGroup: groupId } : {}), ...(style ?? {}), ...(richText ? { richText } : {}),
              ...(stringStyle || cellMetadata && (attr(node, "cm") !== undefined || attr(node, "vm") !== undefined) ? {
                style: { ...(previous ? {} : cellStyles[0]?.style), ...retained.style, ...style?.style,
                  ...(stringStyle ? { xlsxCellStyle: styleId! } : {}),
                  ...(cellMetadata && attr(node, "cm") !== undefined ? { xlsxCellMetadata: attr(node, "cm")! } : {}),
                  ...(cellMetadata && attr(node, "vm") !== undefined ? { xlsxValueMetadata: attr(node, "vm")!, xlsxMetadataValue: value, ...(type === "e" && value.kind === "error" && value.value !== raw ? { xlsxMetadataRawError: raw! } : {}) } : {}) }
              } : {}) };
            if (index === undefined) { await cellIndexes.set(key, cells.size); await cells.set(cells.size, cell); }
            else await cells.set(index, cell);
          }
        }
      }
      // Complete array caches are as authoritative as scalar caches on load.
      // Leave incomplete groups dirty so their missing members are calculated.
      for (const group of arrayGroups.values()) {
        const bounds = group.range;
        const anchorIndex = await cellIndexes.get(bounds.startRow * 16384 + bounds.startColumn);
        const anchor = anchorIndex === undefined ? undefined : await cells.get(anchorIndex);
        if (group.dynamic) {
          for (let row = bounds.startRow; row <= bounds.endRow; row++) for (let column = bounds.startColumn; column <= bounds.endColumn; column++) {
            opc.charge(1);
            const index = await cellIndexes.get(row * 16384 + column);
            if (index !== undefined) await cells.set(index, { ...(await cells.get(index))!, formulaGroup: group.id });
          }
        }
        if (!anchor || anchor.formulaDirty || anchor.formulaGroup !== group.id) continue;
        let complete = true;
        for (let row = bounds.startRow; complete && row <= bounds.endRow; row++) {
          for (let column = bounds.startColumn; column <= bounds.endColumn; column++) {
            opc.charge(1);
            const index = await cellIndexes.get(row * 16384 + column);
            if (index === undefined || (await cells.get(index))!.value.kind === "blank") { complete = false; break; }
          }
        }
        if (!complete) await cells.set(anchorIndex!, { ...anchor, formulaDirty: true });
      }
      let completeSharedGroups = groups;
      if (groups.length) {
        // A shared ref bounds explicitly recorded members; it does not create cells.
        // Keep compact rectangular groups only when every member still belongs to them.
        opc.charge(cells.size * 2 + groups.length * 3);
        const sharedRanges = new Map(groups.map(group => [group.id, group.range]));
        const sharedCounts = new Map<string, number>();
        for await (const cell of cells.values()) {
          const bounds = cell.formulaGroup && sharedRanges.get(cell.formulaGroup);
          if (bounds && cell.row >= bounds.startRow && cell.row <= bounds.endRow &&
            cell.column >= bounds.startColumn && cell.column <= bounds.endColumn) {
            sharedCounts.set(cell.formulaGroup!, (sharedCounts.get(cell.formulaGroup!) ?? 0) + 1);
          }
        }
        completeSharedGroups = groups.filter(group => sharedCounts.get(group.id) ===
          (group.range.endRow - group.range.startRow + 1) * (group.range.endColumn - group.range.startColumn + 1));
        const completeSharedIds = new Set(completeSharedGroups.map(group => group.id));
        for (let index = 0; index < cells.size; index++) {
          const cell = (await cells.get(index))!;
          if (cell.formulaGroup && sharedRanges.has(cell.formulaGroup) && !completeSharedIds.has(cell.formulaGroup)) {
            const { formulaGroup: ignoredGroup, ...retained } = cell;
            await cells.set(index, retained);
          }
        }
      }
      if (!deferredAxes) for await (const metadata of rowState.values()) {
        const allocatedHeight = await allocatedRowHeights.get(metadata.index);
        rows.push(metadata.sizePoints === undefined && allocatedHeight !== undefined && allocatedHeight !== defaultRowHeight
          ? { ...metadata, sizePoints: allocatedHeight, style: { ...metadata.style, xlsxCustomHeight: false, ...(styleRecord(metadata.style) ? {} : { gnumeric: gnode("RowInfo", { HardSize: 0 }) }) } } : metadata);
      }
      const columnState = indexes?.columns ?? new Map<number, AxisMetadata>();
      const columnDeclarations = children(child(source, "cols"), "col");
      // Partition only at declaration boundaries. Visibility transitions can
      // change the first column's collapsed marker independently of its run.
      const boundaries = new Set<number>();
      let hiding = false;
      for (const node of columnDeclarations) {
        const min = integer(attr(node, "min")), max = integer(attr(node, "max"));
        if (min < 1 || max < min || max > 16384) invalid("invalid column span");
        opc.charge(1); boundaries.add(min - 1); boundaries.add(max);
        hiding ||= boolean(attr(node, "hidden"));
      }
      if (hiding) for (const index of [...boundaries]) if (index < 16384) boundaries.add(index + 1);
      const columnBoundaries = [...boundaries].sort((a, b) => a - b);
      let expandedColumns = 0;
      for (const node of columnDeclarations) {
        const min = integer(attr(node, "min")), max = integer(attr(node, "max"));
        if (min < 1 || max < min || max > 16384) invalid("invalid column span");
        const first = columnBoundaries.indexOf(min - 1), stop = columnBoundaries.indexOf(max);
        const count = stop - first;
        if (count > (context.limits.workbookNodes ?? Infinity) - expandedColumns) limit("column metadata");
        expandedColumns += count;
        opc.charge(count);
        const width = attr(node, "width") === undefined ? undefined : number(attr(node, "width"));
        const sizePoints = width === undefined ? undefined : width * xlsxColumnWidthPoints;
        const widthStyle = sizePoints === undefined || sizePoints <= 4 ? undefined : { xlsxWidth: width!,
          xlsxCustomWidth: boolean(attr(node, "customWidth")) && !boolean(attr(node, "bestFit")) };
        const outlineLevel = integer(attr(node, "outlineLevel"));
        for (let ordinal = first; ordinal < stop; ordinal++) {
          const index = columnBoundaries[ordinal]!, repetitions = columnBoundaries[ordinal + 1]! - index;
          const previous = await columnState.get(index) ?? { index, ...(repetitions > 1 ? { repetitions } : {}),
            hidden: false, outlineLevel: 0, collapsed: false };
          const columnStyle = cellStyles[columnStyles?.[index] ?? -1];
          const inherited = styleRecord(columnStyle?.style);
          const style = { ...previous.style, ...widthStyle, ...(inherited ? { gnumeric: {
            ...inherited, attributes: { ...inherited.attributes, Format: columnStyle?.format ?? "General" }
          } as unknown as ImportedValue } : {}) };
          await columnState.set(index, { ...previous,
            ...(outlineLevel > 0 ? { outlineLevel, collapsed: boolean(attr(node, "collapsed")) } : {}),
            ...(widthStyle === undefined ? {} : { sizePoints: sizePoints! }),
            ...(Object.keys(style).length ? { style } : {}) });
        }
        // Native XLSX applies outlines before hiding. Only newly hidden columns
        // change adjacent summary markers; absent/false hidden never unhides.
        if (boolean(attr(node, "hidden"))) {
          opc.charge(count);
          let changed = false, previousOutline = 0;
          for (let ordinal = first; ordinal < stop; ordinal++) {
            const index = columnBoundaries[ordinal]!;
            const column = (await columnState.get(index))!;
            const collapsed = changed && previousOutline > (column.outlineLevel ?? 0) ? false : column.collapsed ?? false;
            changed = !column.hidden;
            if (changed) previousOutline = column.outlineLevel ?? 0;
            await columnState.set(index, { ...column, hidden: true, collapsed });
          }
          if (changed && max < 16384 && previousOutline > 0) {
            const adjacent = await columnState.get(max);
            if (!adjacent) {
              if (expandedColumns >= (context.limits.workbookNodes ?? Infinity)) limit("column metadata");
              expandedColumns++; opc.charge(1);
            }
            if (previousOutline > (adjacent?.outlineLevel ?? 0)) {
              await columnState.set(max, { ...(adjacent ?? { index: max }), collapsed: true });
            }
          }
        }
      }
      if (!deferredAxes) for await (const column of columnState.values()) columns.push(column);
      if (deferredAxes) axisSources.push({ indexes: indexes!, defaultRowHeight });
      const records: UnsupportedRecord[] = [...(controls ? [controls.record] : []), ...pivots];
      const hyperlinkRegions: ImportedValue[] = [];
      for (const link of children(child(source, "hyperlinks"), "hyperlink")) {
        const bounds = range(attr(link, "ref"));
        const location = attr(link, "location"), tooltip = attr(link, "tooltip");
        const relationId = attr(link, "id", relationships);
        const relationship = sheetRelations.find(part => part.id === relationId && part.type === relationships + "/hyperlink");
        let target: string | undefined, type: string | undefined;
        if (relationship?.external) { const url = relationship.target.toLowerCase(); type = url.startsWith("mailto:") ? "GnmHLinkEMail" : url.startsWith("http:") || url.startsWith("https:") ? "GnmHLinkURL" : "GnmHLinkExternal"; target = relationship.target + (location === undefined ? "" : "#" + location); }
        else if (relationship?.target.startsWith("#")) { target = relationship.target.slice(1); type = "GnmHLinkCurWB"; }
        else if (location && relationId === undefined) { target = location; type = "GnmHLinkCurWB"; }
        if (!target || !type) { await context.diagnostic?.({ severity: "warning", code: "xlsx-hyperlink",
          message: `${name}!${formatA1(bounds.startRow, bounds.startColumn)} : Unknown type of hyperlink` }); continue; }
        const hyperlink: ImportedValue = { name: "HyperLink", namespace: "http://www.gnumeric.org/v10.dtd", text: "", children: [],
          attributes: Object.entries({ type, target, ...(tooltip === undefined ? {} : { tip: tooltip }) }).map(([name, value]) => ({ name, namespace: "", value })) };
        const style: ImportedValue = { name: "Style", namespace: "http://www.gnumeric.org/v10.dtd", text: "", attributes: [], children: [hyperlink] };
        hyperlinkRegions.push({ name: "StyleRegion", namespace: "http://www.gnumeric.org/v10.dtd", text: "",
          attributes: Object.entries({ startCol: bounds.startColumn, startRow: bounds.startRow, endCol: bounds.endColumn, endRow: bounds.endRow }).map(([name, value]) => ({ name, namespace: "", value: String(value) })), children: [style] });
        // Merge metadata into existing cell styles so later per-cell style export cannot overwrite the link.
        opc.charge(cells.size);
        for (let index = 0; index < cells.size; index++) {
          const cell = (await cells.get(index))!;
          if (cell.row < bounds.startRow || cell.row > bounds.endRow || cell.column < bounds.startColumn || cell.column > bounds.endColumn) continue;
          const saved = cell.style?.gnumeric;
          const original = saved && !Array.isArray(saved) && typeof saved === "object" ? saved as { readonly [key: string]: ImportedValue } : undefined;
          await cells.set(index, { ...cell, style: { ...cell.style, gnumeric: { ...(original ?? style as { readonly [key: string]: ImportedValue }),
            children: [...(Array.isArray(original?.children) ? original.children : []), hyperlink] } } });
        }
      }
      if (hyperlinkRegions.length) records.push({ source: "Gnumeric_XmlIO:sax", kind: "Styles", disposition: "retained", data: {
        name: "Styles", namespace: "http://www.gnumeric.org/v10.dtd", text: "", attributes: [], children: hyperlinkRegions } });
      for (const part of sheetRelations.filter(r => r.type === threadedRelationships + "threadedComment")) {
        if (part.external) invalid("external threaded comment part");
        if ((await opc.relations(part.target)).length)
          throw new SsconvertError("unsupported-feature", "Unsupported XLSX threaded comment relationships");
        const node = await opc.document(part.target);
        if (node.namespace !== threadedNamespace || node.localName !== "ThreadedComments") invalid("threaded comment part");
        records.push({ source: part.target, kind: "ThreadedComments", disposition: "retained", data: readXlsxCellMetadata(node) });
      }
      const commentsPart = sheetRelations.find(part => !part.external && part.type === relationships + "/comments");
      let comments = commentsPart ? await opc.document(commentsPart.target) : undefined;
      if (comments) comments = await recognize(comments, "xlsx_comments_dtd", context);
      records.push(...readXlsxMetadata(source, theme));
      for (const table of children(child(source, "tableParts"), "tablePart")) {
        const part = sheetRelations.find(part => part.id === attr(table, "id", relationships)
          && part.type === relationships + "/table" && !part.external);
        if (!part) invalid("missing table part");
        const document = await opc.document(part.target);
        rootIs(document, "table");
        records.push(record(document, part.target));
      }
      const noteDrawings: XmlElement[] = [];
      for (const extension of children(child(source, "extLst"), "ext")) {
        if (attr(extension, "uri") === undefined) await context.diagnostic?.({ severity: "warning", code: "xlsx-extension",
          message: `${name}!${formatA1(nextRow, cells.size ? (await cells.get(cells.size - 1))!.column + 1 : 0)} : Encountered uninterpretable "ext" extension with missing namespace` });
      }
      const handled = new Set(["sheetData", "cols", "dimension", "mergeCells", "sheetViews"]);
      for (const node of source.children) if (spreadsheetNamespaces.has(node.namespace) && !handled.has(node.localName)
        && !(controls && ["drawing", "legacyDrawing"].includes(node.localName))) records.push(record(node, relation.target));
      for (const part of sheetRelations) {
        if (part.external) continue;
        const referencedDrawing = ["drawing", "legacyDrawing", "legacyDrawingHF"].some(type => children(source, type)
          .some(node => attr(node, "id", relationships) === part.id));
        if (part.type === relationships + "/comments"
          || referencedDrawing && ["drawing", "vmlDrawing"].some(type => part.type === relationships + "/" + type)) {
          const document = await opc.document(part.target, part.type === relationships + "/vmlDrawing" ? "vml" : undefined);
          if (!controls?.ids.has(part.id) || comments && part.type === relationships + "/vmlDrawing") records.push(record(document, part.target));
          if (part.type === relationships + "/drawing") for (const related of await opc.relations(part.target)) {
            if (related.external || related.type !== relationships + "/chart") continue;
            const chart = await opc.document(related.target);
            records.push({ source: related.target, kind: "chart", disposition: "retained", data: {
              drawing: part.target, id: related.id, xml: record(chart, related.target).data!, images: await opc.chartImages(related.target, chart)
            } });
          }
          if (part.type === relationships + "/vmlDrawing" && children(source, "legacyDrawing").some(node => attr(node, "id", relationships) === part.id)) noteDrawings.push(document);
        }
      }
      if (comments) records.push(readXlsxComments(comments, context, noteDrawings));
      const visibility = attr(sheetNode, "state");
      const sheetView = child(child(source, "sheetViews"), "sheetView");
      const viewAttributes: Record<string, ImportedValue> = {};
      for (const [source, target, invert] of [["showFormulas", "DisplayFormulas", false], ["showZeros", "HideZero", true],
        ["showGridLines", "HideGrid", true], ["showRowColHeaders", "HideColHeader", true], ["showRowColHeaders", "HideRowHeader", true],
        ["showOutlineSymbols", "DisplayOutlines", false], ["rightToLeft", "RTL_Layout", false]] as const) {
        const value = attr(sheetView, source); if (value !== undefined) viewAttributes[target] = (invert ? !boolean(value) : boolean(value)) ? "1" : "0";
      }
      const protection = child(source, "sheetProtection");
      const protectedAllow = protection ? Object.fromEntries(Object.entries(xlsxProtectionDefaults).map(([name, fallback]) =>
        [name, !(attr(protection, name) === undefined ? fallback : boolean(attr(protection, name)))])) : undefined;
      const password = attr(protection, "password");
      const protectedPasswordHash = protection && !xlsxPasswordAlgorithmFields.some(name => attr(protection, name) !== undefined)
        ? password === undefined ? 0 : password.length > 0 && password.length <= 4 &&
          [...password].every(character => "0123456789abcdefABCDEF".includes(character)) ? Number.parseInt(password, 16) : undefined
        : undefined;
      if (protection) viewAttributes.Protected = boolean(attr(child(source, "sheetProtection"), "sheet")) ? "1" : "0";
      const importedCells: Cell[] = [];
      if (!storedCells) for await (const cell of cells.values()) importedCells.push(cell);
      sheets.push({ id, name, cells: importedCells, size: { rows: 1048576, columns: 16384 },
        visibility: visibility === "hidden" ? "hidden" : visibility === "veryHidden" ? "very-hidden" : "visible", rows, columns,
        merges: children(child(source, "mergeCells"), "mergeCell").map(node => range(attr(node, "ref"))), formulaGroups: [...completeSharedGroups, ...arrayGroups.values()],
        view: { ...dimensions, ...(child(source, "sheetFormatPr") ? { xlsxFormat: data(child(source, "sheetFormatPr")!) } : {}),
          ...(cellStyles[0]?.style ? { xlsxDefaultStyle: cellStyles[0].style } : {}),
          ...(inheritedRegions.length ? { xlsxInheritedStyles: gnode("Styles", {}, inheritedRegions) } : {}),
          ...(protectedPasswordHash === undefined ? {} : { protectedPasswordHash }), ...(protectedAllow ? { protectedAllow } : {}), ...(child(source, "sheetViews") ? { xlsx: data(child(source, "sheetViews")!) } : {}),
          gnumeric: viewAttributes, ...(attr(sheetView, "zoomScale") === undefined ? {} : { zoom: number(attr(sheetView, "zoomScale")) / 100 }) },
        ...(records.length ? { unsupportedRecords: records } : {}) });
    }
    const names: NamedExpression[] = [];
    for (const node of children(child(workbook, "definedNames"), "definedName")) {
      const importedName = attr(node, "name"); if (!importedName) continue;
      const name = importedName.startsWith("_xlnm.") && unprefixedNames.has(importedName.slice(6)) ? importedName.slice(6) : importedName;
      if (importedName.startsWith("_xlnm.") && name === "Print_Area" && node.text === "!#REF!") continue;
      const sheetIndex = attr(node, "localSheetId"), sheet = sheetIndex === undefined ? undefined : sheets[integer(sheetIndex)];
      const position = { sheet: sheet?.id ?? sheets[0]?.id ?? "sheet-1", row: 0, column: 0 };
      const expression = decodeXlsxString(node.text);
      if (expression && !parseExpression("=" + expression, { maximumDepth: context.limits.formulaDepth, grammar: excelGrammar, position, signal: context.signal }).ok) {
        const message = `At A1: '${expression}' Invalid expression\n`;
        await context.diagnostic?.({ code: "xlsx-name-expression", severity: "warning", message,
          bytes: warningBytes(message, context) }); continue;
      }
      const openFormula = readOpenFormula(node);
      const semantics = { ...readFormulaSemantics(node), ...(openFormula === undefined ? { arrayStringLiterals: true } : {}) };
      const imported = { name, ...(openFormula?.position ? { position: { ...openFormula.position, sheet: sheets.find(s => s.name === openFormula.position!.sheet)?.id ?? openFormula.position.sheet } } : {}), expression: openFormula?.source ?? (expression ? formula(expression, position.sheet, 0, 0, context, semantics.arrayStringLiterals, externalLinks) : "=#REF!"), ...semantics, ...(sheet ? { sheet: sheet.id } : {}) };
      opc.charge(names.length);
      const existing = names.findIndex(n => n.name === name && n.sheet === sheet?.id);
      if (existing < 0) names.push(imported); else names[existing] = imported;
    }
    const calc = child(workbook, "calcPr");
    const view = child(child(workbook, "bookViews"), "workbookView"), active = sheets[integer(attr(view, "activeTab"))];
    const documentProperties: Record<string, ImportedValue> = {};
    const coreRelation = rootRelations.find(r => !r.external && r.type === packageRelationships + "/metadata/core-properties");
    if (coreRelation) {
      const core = await recognize(await opc.document(coreRelation.target), "xlsx_docprops_core_dtd", context);
      const fields: Readonly<Record<string, string>> = { title: "dc:title", subject: "dc:subject", description: "dc:description", creator: "meta:initial-creator", language: "dc:language",
        lastModifiedBy: "dc:creator", lastPrinted: "meta:print-date", created: "meta:creation-date", modified: "dc:date", revision: "meta:editing-cycles", category: "gsf:category" };
      for (const node of core.children) {
        if (!["XL_NS_PROP_CP", "XL_NS_PROP_DC", "XL_NS_PROP_DCTERMS"].some(ns => xlsxNamespaces[ns]?.includes(node.namespace))) continue;
        const key = fields[node.localName]; if (key && node.text) documentProperties[key] = node.text;
        if (node.localName === "keywords" && node.text) documentProperties["dc:keywords"] = node.text.split(" ").filter(Boolean);
      }
    }
    const book: Workbook = { sheets, names, dateSystem: date1904 ? "1904" : "1900",
      ...(attr(calc, "fullPrecision") !== undefined ? { fullPrecision: !["0", "false", "off"].includes(attr(calc, "fullPrecision")!) } : {}),
      calculationMode: attr(calc, "calcMode") === "manual" ? "manual" : "automatic",
      ...(calc ? { iteration: { enabled: boolean(attr(calc, "iterate")), maximum: integer(attr(calc, "iterateCount"), 100), tolerance: number(attr(calc, "iterateDelta"), 0.001) } } : {}),
      ...(active ? { activeSheet: active.id } : {}), ...((view || normal) ? { view: { ...(view ? { xlsx: data(view) } : {}), ...(normal ? { xlsxNormalStyle: normal.style.gnumeric } : {}) } } : {}),
      ...(Object.keys(documentProperties).length ? { properties: documentProperties } : {}),
      ...(workbookRecords.length ? { unsupportedRecords: workbookRecords } : {}) };
    if (sourceEligible && storedCells) return { metadata: book,
      ...(deferredAxes ? { async *axes(sheet: string, kind: "rows" | "columns") {
        const index = sheets.findIndex(value => value.id === sheet);
        if (index < 0 || kind !== "rows" && kind !== "columns") throw new SsconvertError("invalid-request", "Unknown XLSX axis");
        try { yield* storedAxisRecords(axisSources[index]!, kind); }
        catch (error) { return translateFailure(error, context); }
      } } : {}),
      async *cells(sheet: string) {
      const index = sheets.findIndex(value => value.id === sheet);
      if (index < 0) throw new SsconvertError("invalid-request", "Unknown XLSX sheet");
      try { yield* storedCells.values(index, true); }
      catch (error) { return translateFailure(error, context); }
    } };
    if (deferredAxes) for (let index = 0; index < sheets.length; index++) {
      const rows: AxisMetadata[] = [], columns: AxisMetadata[] = [];
      for await (const axis of storedAxisRecords(axisSources[index]!, "rows")) rows.push(axis);
      for await (const axis of storedAxisRecords(axisSources[index]!, "columns")) columns.push(axis);
      sheets[index] = { ...sheets[index]!, rows, columns };
    }
    if (storedCells) for (let index = 0; index < sheets.length; index++) {
      const cells: Cell[] = []; for await (const cell of storedCells.values(index)) cells.push(cell);
      sheets[index] = { ...sheets[index]!, cells };
    }
    return book;
  } catch (error) { return translateFailure(error, context); }
  finally { await opc.close(); }
}

/** Both native savers use transitional namespaces, but different edition handlers. */
export function createXlsxWriter(edition: "2006" | "2008"): NonNullable<import("@poe-code/spreadsheet-engine/codecs/types").Codec["write"]> {
  const stream = createXlsxStreamWriter(edition);
  return async (book, options, context) => {
    const chunks: Uint8Array[] = []; let length = 0;
    for await (const bytes of stream(book, options, context)) { chunks.push(bytes.slice()); length += bytes.length; }
    const result = new Uint8Array(length); let offset = 0;
    for (const bytes of chunks) { result.set(bytes, offset); offset += bytes.length; }
    return result;
  };
}

export function createXlsxStreamWriter(edition: "2006" | "2008"): NonNullable<Codec["writeStream"]> & NonNullable<Codec["writeWorkbookSource"]> {
  return async function* (input: Workbook | WorkbookSource, _options, context) {
    let storage: import("@poe-code/spreadsheet-engine/contracts").WorkingStorage | undefined;
    let axes: ReturnType<typeof createAxisStorage> | undefined, formattedAxes: ReturnType<typeof createAxisStorage> | undefined;
    let closed = false, closing: Promise<void> | undefined, failure: { error: unknown } | undefined;
    const close = () => {
      closed = true;
      return closing ??= Promise.resolve().then(async () => { await axes?.close(); await formattedAxes?.close(); await storage?.close(); });
    };
    context.own(close);
    try {
    context.signal.throwIfAborted();
    const { element: xml, stream: xmlStream, charge } = createXlsxXml(context);
    const source = "metadata" in input ? await ownWorkbookSource(input, context.limits, () => context.signal.throwIfAborted(), context.createWorkingStorage?.bind(context)) : undefined;
    let book = snapshotXlsxWorkbook(source?.metadata ?? input as Workbook, context, charge);
    const suppliedCells = (sheet: Sheet) => source?.cells(sheet.id) ?? sheet.cells;
    for (const record of book.unsupportedRecords ?? []) {
      charge();
      if (record.kind === "powerPivotData")
        throw new SsconvertError("unsupported-feature", "Unsupported XLSX Power Pivot data model: export would lose embedded table data");
      if (record.kind === "MapInfo")
        throw new SsconvertError("unsupported-feature", "Unsupported XLSX XML mappings: export would lose schemas and bound cells");
      if (record.kind === "non-worksheet")
        throw new SsconvertError("unsupported-feature", "Unsupported XLSX non-worksheet sheet: export would lose workbook tabs, including chart sheets");
    }
    if (book.sheets.length > context.limits.sheets) limit("sheets");
    const odfCharts = [];
    for (const [index, sheet] of book.sheets.entries()) odfCharts.push(await writeOdfCharts(book, sheet, index + 1, xml, charge, context, suppliedCells));
    let admittedCells = 0;
    for (const sheet of book.sheets) {
      charge(); admittedCells += sheet.cells.length; if (admittedCells > context.limits.cells) limit("cells");
      for (const record of sheet.unsupportedRecords ?? []) {
        charge();
        if (record.kind === "oleObjects")
          throw new SsconvertError("unsupported-feature", "Unsupported XLSX embedded objects: export would lose attached files and worksheet anchors");
        if (record.kind === "singleXmlCells")
          throw new SsconvertError("unsupported-feature", "Unsupported XLSX XML mappings: export would lose schemas and bound cells");
        if (record.kind === "drawing" || record.kind === "wsDr")
          throw new SsconvertError("unsupported-feature", `Unsupported XLSX worksheet drawing in '${sheet.name}': export would lose shapes or charts`);
        if (record.kind === "extLst") {
          const extensions = metadataNode(record.data, charge);
          if (extensions?.children.some(extension => extension.children.some(node =>
            node.namespace === "http://schemas.microsoft.com/office/spreadsheetml/2009/9/main" && node.name === "dataValidations")))
            throw new SsconvertError("unsupported-feature", `Unsupported XLSX extended data validation in '${sheet.name}': export would lose cell constraints`);
        }
      }
    }
    if (!context.preserveFormulaCaches) {
      let missingCache = false;
      const missing = new Map<string, Set<Cell>>();
      const missingGroups = new Map<string, Set<string>>();
      const sheets = book.sheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell => {
        charge();
        if (!cell.formula || cell.cachedResult !== undefined || cell.value.kind !== "blank") return { ...cell, formulaDirty: false };
        missingCache = true;
        if (cell.formulaGroup) {
          const groups = missingGroups.get(sheet.id) ?? new Set<string>();
          groups.add(cell.formulaGroup); missingGroups.set(sheet.id, groups);
        }
        const cells = missing.get(sheet.id) ?? new Set<Cell>(); cells.add(cell); missing.set(sheet.id, cells);
        return { ...cell, formulaDirty: true };
      }) }));
      if (missingCache) {
        const calculated = recalculateWorkbook({ ...book, calculationMode: "automatic", sheets }, context);
        book = { ...book, sheets: book.sheets.map((sheet, index) => {
          const values = new Map(calculated.sheets[index]!.cells.map(cell => { charge(); return [`${cell.row}:${cell.column}`, cell] as const; }));
          return { ...sheet, cells: sheet.cells.map(cell => {
            charge();
            return (missing.get(sheet.id)?.has(cell) || cell.formulaGroup && missingGroups.get(sheet.id)?.has(cell.formulaGroup)) ? values.get(`${cell.row}:${cell.column}`) ?? cell : cell;
          }) };
        }) };
      }
    }
    const namespace = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
    const databaseTables = odfDatabaseTables(book, context, charge);
    const cellMetadata = writeXlsxCellMetadata(book, xml, charge);
    const differentialRecord = book.unsupportedRecords?.find(record => record.kind === "dxfs" && metadataNode(record.data, charge)?.namespace === namespace);
    const differentialNode = metadataNode(differentialRecord?.data, charge);
    if (differentialNode && (differentialNode.name !== "dxfs" || Object.keys(differentialNode.attributes).some(key => key !== "count") || differentialNode.children.some(node => node.name !== "dxf")))
      throw new SsconvertError("unsupported-feature", "Unsupported XLSX differential style table");
    const normalStyle = metadataNode(book.view?.xlsxNormalStyle ?? book.view?.defaultStyle, charge);
    const normalFont = normalStyle?.children.find(node => node.name === "Font");
    const xlsxColumnWidthPoints = columnWidthPoints(normalFont?.text || "Sans", Number(normalFont?.attributes.Unit ?? 10));
    const tableStyles = metadataNode(book.unsupportedRecords?.find(record => record.kind === "tableStyles")?.data, charge);
    const styles = createXlsxStyles(xml, edition, namespace, charge, differentialNode?.children, normalStyle, tableStyles);
    const zip = createZipCodec(); const bounds = { ...zipLimits(context), maxArchiveBytes: context.limits.outputBytes,
      maxEntryBytes: context.limits.outputBytes, maxTotalBytes: context.limits.outputBytes, maxTextBytes: context.limits.outputBytes };
    if (closed) throw new SsconvertError("invalid-request", "XLSX writer is closed");
    storage = context.createWorkingStorage?.();
    if (closed) throw new SsconvertError("invalid-request", "XLSX writer is closed");
    axes = createAxisStorage(storage, context.signal);
    const staged = storage ? zip.createStagedWriter(storage, bounds, context.signal) : undefined;
    let members = 0;
    const entries: ZipEntry[] = [], types: { name: string; type: string }[] = [
      { name: "xl/workbook.xml", type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml" }
    ];
    let plainBytes = 0;
    const declaration = '<?xml version="1.0" encoding="UTF-8"?>\n';
    const modified = new Date(context.clock?.now() ?? Date.UTC(2000, 0, 1));
    async function add(name: string, content: string | Uint8Array | AsyncIterable<Uint8Array>, type?: string): Promise<void> {
      context.signal.throwIfAborted();
      if (members >= bounds.maxMembers) limit("members");
      const attributes = { modified, mode: 0o644, directory: false, symlink: false, compression: "deflate" as const };
      async function* text() {
        yield declaration;
        if (typeof content === "string") { charge(content.length); yield content; }
        else if (!(content instanceof Uint8Array)) {
          // Keep the existing UTF-16 work accounting while replaying staged UTF-8.
          const decoder = new TextDecoder();
          for await (const chunk of content) { charge(decoder.decode(chunk, { stream: true }).length); yield chunk; }
          charge(decoder.decode().length);
        }
        yield "\n";
      }
      async function* bytes() {
        if (content instanceof Uint8Array) {
          charge(content.length);
          if (content.length > context.limits.outputBytes - plainBytes) limit("output bytes");
          plainBytes += content.length; yield content; return;
        }
        for await (const chunk of encodeTextStream(text(), "UTF-8", false, context)) {
          if (chunk.length > context.limits.outputBytes - plainBytes) limit("output bytes");
          plainBytes += chunk.length; yield chunk;
        }
      }
      if (staged) await staged.addSource(name, bytes(), attributes);
      else {
        // Explicit SDK convenience when the caller supplies no working storage.
        const chunks: Uint8Array[] = []; let length = 0;
        for await (const chunk of bytes()) { chunks.push(chunk.slice()); length += chunk.length; }
        const payload = new Uint8Array(length); let offset = 0;
        for (const chunk of chunks) { payload.set(chunk, offset); offset += chunk.length; }
        entries.push(await zip.makeZipEntry(name, payload, attributes, bounds, context.signal));
      }
      members++;
      if (type) types.push({ name, type });
    }
    const relationshipXml = (items: readonly { id: string; type: string; target: string; external?: boolean }[]) =>
      xml("Relationships", { xmlns: packageRelationships }, [...items].reverse().map(r => xml("Relationship", {
        Id: r.id, Type: r.type, Target: r.target, ...(r.external ? { TargetMode: "External" } : {}) })).join(""));
    const workbookRelations: { id: string; type: string; target: string }[] = [];
    const pivots = createXlsxPivots(book, xml, context, charge, styles.numberFormat);
    async function addPivot(part: PivotPart) {
      await add("xl/" + part.name, part.content, "application/vnd.openxmlformats-officedocument.spreadsheetml." + part.type + "+xml");
      if (part.relations.length) {
        const slash = part.name.lastIndexOf("/");
        await add("xl/" + part.name.slice(0, slash + 1) + "_rels/" + part.name.slice(slash + 1) + ".rels", relationshipXml(part.relations));
      }
    }
    for (const part of pivots.parts) await addPivot(part);
    const externalLinks = new XlsxExternalLinkWriter(book, charge);
    // States 1/2 mean seen once/repeated; state >= 3 stores assigned ID + 3.
    // The same external key table serves both counting and stable ID lookup.
    const stringIndex = storage ? new ZipDirectoryIndex(storage, { maximumKeyLength: Infinity, signal: context.signal }) : new Map<string, number>();
    const shared: Cell[] = [];
    const sharedTape = storage ? new ZipWriteChain(storage, 16384, context.signal, async signal => { signal.throwIfAborted(); }) : undefined;
    const sharedBuffer = new Uint8Array(16384); let sharedBytes = 0, sharedTotal = 0;
    let sharedReferences = 0, sharedCount = 0;
    let totalCells = 0;
    const sourceCounts = source ? new Map<string, number>() : undefined;
    for (const sheet of book.sheets) {
      let count = 0;
      for await (const cell of suppliedCells(sheet)) {
        charge(); count++; if (++totalCells > context.limits.cells) limit("cells");
        const value = cell.formula ? cell.cachedResult ?? cell.value : cell.value;
        if (!cell.formula && value.kind === "string") {
          const key = JSON.stringify([value.value, cell.richText ?? []]), count = await stringIndex.get(key) ?? 0;
          if (count < 2) await stringIndex.set(key, count + 1);
        }
      }
      sourceCounts?.set(sheet.id, count);
    }
    if (book.sheets.length > context.limits.sheets) limit("sheets");
    const active = Math.max(0, book.sheets.findIndex(sheet => sheet.id === book.activeSheet));
    const sheetNodes: string[] = [];
    for (const [index, sheet] of book.sheets.entries()) {
      context.signal.throwIfAborted();
      const chartSheet = sheet.unsupportedRecords?.find(record => record.kind === "chart-sheet");
      if (chartSheet) {
        if ((sourceCounts?.get(sheet.id) ?? sheet.cells.length) > 0) throw new SsconvertError("unsupported-feature", "Chart sheets cannot contain worksheet cells");
        const value = chartSheet.data;
        if (!value || typeof value !== "object" || !("xml" in value) || !("width" in value) || !("height" in value)) invalid("invalid chart sheet");
        const chart = metadataNode(value.xml, charge), width = Number(value.width), height = Number(value.height);
        if (!chart || chart.name !== "chartSpace" || !(width > 0 && height > 0) || !Number.isFinite(width + height)) invalid("invalid chart sheet");
        const namespaces = new Map([["http://schemas.openxmlformats.org/drawingml/2006/chart", "c"], ["http://schemas.openxmlformats.org/drawingml/2006/main", "a"]]);
        const render = (node: NonNullable<typeof chart>): string => {
          charge(); const prefix = namespaces.get(node.namespace);
          if (!prefix || Object.keys(node.attributes).some(name => name.includes(":") && name !== "xml:space"))
            throw new SsconvertError("unsupported-feature", "Unsupported chart sheet namespace or relationship");
          return xml(prefix + ":" + node.name, node.attributes, escapeXlsx(node.text) + node.children.map(render).join(""));
        };
        const number = index + 1;
        await add(`xl/charts/chart${number}.xml`, xml("c:chartSpace", { "xmlns:c": "http://schemas.openxmlformats.org/drawingml/2006/chart", "xmlns:a": "http://schemas.openxmlformats.org/drawingml/2006/main" }, chart.children.map(render).join("")), "application/vnd.openxmlformats-officedocument.drawingml.chart+xml");
        const drawing = xml("xdr:wsDr", { "xmlns:xdr": "http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing", "xmlns:a": "http://schemas.openxmlformats.org/drawingml/2006/main", "xmlns:r": relationships },
          xml("xdr:absoluteAnchor", {}, xml("xdr:pos", { x: 0, y: 0 }) + xml("xdr:ext", { cx: Math.round(width * 12700), cy: Math.round(height * 12700) }) +
            xml("xdr:graphicFrame", { macro: "" }, xml("xdr:nvGraphicFramePr", {}, xml("xdr:cNvPr", { id: 1, name: sheet.name }) + xml("xdr:cNvGraphicFramePr")) +
              xml("xdr:xfrm", {}, xml("a:off", { x: 0, y: 0 }) + xml("a:ext", { cx: 0, cy: 0 })) +
              xml("a:graphic", {}, xml("a:graphicData", { uri: "http://schemas.openxmlformats.org/drawingml/2006/chart" }, xml("c:chart", { "xmlns:c": "http://schemas.openxmlformats.org/drawingml/2006/chart", "r:id": "rId1" })))) + xml("xdr:clientData")));
        await add(`xl/drawings/drawing${number}.xml`, drawing, "application/vnd.openxmlformats-officedocument.drawing+xml");
        await add(`xl/drawings/_rels/drawing${number}.xml.rels`, relationshipXml([{ id: "rId1", type: relationships + "/chart", target: `../charts/chart${number}.xml` }]));
        const partName = `chartsheets/sheet${number}.xml`;
        await add("xl/" + partName, xml("chartsheet", { xmlns: namespace, "xmlns:r": relationships },
          xml("sheetViews", {}, xml("sheetView", { workbookViewId: 0 })) + xml("pageMargins", { left: 0.3, right: 0.3, top: 0.3, bottom: 0.3, header: 0, footer: 0 }) +
          xml("pageSetup", { orientation: width > height ? "landscape" : "portrait", paperSize: 9 }) + xml("drawing", { "r:id": "rId1" })), "application/vnd.openxmlformats-officedocument.spreadsheetml.chartsheet+xml");
        await add(`xl/chartsheets/_rels/sheet${number}.xml.rels`, relationshipXml([{ id: "rId1", type: relationships + "/drawing", target: `../drawings/drawing${number}.xml` }]));
        const id = `rId${workbookRelations.length + 1}`;
        workbookRelations.push({ id, type: relationships + "/chartsheet", target: partName });
        sheetNodes.push(xml("sheet", { name: sheet.name, sheetId: number, "r:id": id, state: sheet.visibility === "very-hidden" ? "veryHidden" : sheet.visibility === "hidden" ? "hidden" : undefined }));
        continue;
      }
      types.push({ name: `xl/worksheets/sheet${index + 1}.xml`, type: "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml" });
      const rows = Math.min(sheet.size?.rows ?? 65536, 1048576), columns = Math.min(sheet.size?.columns ?? 256, 16384);
      const validateRange = (r: Range) => {
        charge();
        if (![r.startRow, r.endRow, r.startColumn, r.endColumn].every(Number.isSafeInteger) || r.startRow < 0 || r.startColumn < 0 || r.endRow < r.startRow || r.endColumn < r.startColumn || r.endRow >= rows || r.endColumn >= columns)
          throw new SsconvertError("unsupported-feature", "Unsupported ssconvert feature: XLSX range outside writer sheet limits");
      };
      for (const r of sheet.merges ?? []) validateRange(r);
      for (const group of sheet.formulaGroups ?? []) validateRange(group.range);
      let rowInfo = axes.axis(), columnInfo = axes.axis();
      const rowRegions: AxisMetadata[] = [], columnRegions: AxisMetadata[] = [];
      for (const record of sheet.unsupportedRecords ?? []) {
        charge();
        if (record.kind !== "Styles") continue;
        for (const region of metadataNode(record.data, charge)?.children ?? []) {
          const a = region.attributes, node = region.children.find(n => n.name === "Style");
          if (!node) continue;
          const r = { startRow: Number(a.startRow), endRow: Number(a.endRow), startColumn: Number(a.startCol), endColumn: Number(a.endCol) };
          validateRange(r);
          if (a.Format === undefined && Object.keys(node.attributes).length === 0 && node.children.length > 0 &&
            node.children.every(child => child.name === "Condition" || child.name === "Conditions")) continue;
          const fullRows = r.startRow === 0 && r.endRow === rows - 1;
          const fullColumns = r.startColumn === 0 && r.endColumn === columns - 1;
          if (fullRows === fullColumns) continue;
          const start = fullRows ? r.startColumn : r.startRow, end = fullRows ? r.endColumn : r.endRow;
          (fullRows ? columnRegions : rowRegions).push({ index: start, repetitions: end - start + 1,
            style: { gnumeric: { ...node, attributes: { ...node.attributes, ...(a.Format === undefined ? {} : { Format: a.Format }) } } as unknown as ImportedValue } });
        }
      }
      // A bounded coordinate lookup keeps inherited cell styles inside column
      // runs addressable without creating a storage record for every column.
      const columnStarts = new Int32Array(columns).fill(-1);
      let axisWork = 0, sizedRows = 0, baseline: AxisMetadata | undefined;
      function hasRowStyle(info: AxisMetadata): boolean {
        const style = styleRecord(info.style);
        // ODF supplies an empty Style with the implicit Sans font even for
        // geometry-only rows. Actual cell formatting must remain on the row.
        return !!style && (Object.keys(style.attributes).length > 0 || style.children.some(child =>
          child.name !== "Font" || Object.keys(child.attributes).length > 0 || child.children.length > 0 || !!child.text && child.text !== "Sans"));
      }
      for (const [kind, maximum, target] of [["rows", rows, rowInfo], ["columns", columns, columnInfo]] as const) {
        for await (const run of source?.axes ? source.axes(sheet.id, kind) : sheet[kind] ?? []) {
          if (run.index < 0 || run.index + (run.repetitions ?? 1) > maximum)
            throw new SsconvertError("unsupported-feature", "Unsupported ssconvert feature: XLSX axis outside writer sheet limits");
          if (++axisWork % 64 === 0) { await yieldEventLoop(); context.signal.throwIfAborted(); }
          charge(2); await target.add(run);
        }
      }
      for (const [kind, regions, original] of [["rows", rowRegions, rowInfo], ["columns", columnRegions, columnInfo]] as const) {
        const target = regions.length ? (formattedAxes ??= createAxisStorage(storage, context.signal)).axis() : original;
        for await (const run of regions.length ? axisStyleRegions(original.values(), regions, charge) : original.values()) {
          if (++axisWork % 64 === 0) { await yieldEventLoop(); context.signal.throwIfAborted(); }
          charge();
          if (regions.length) await target.add(run);
          if (kind === "columns") columnStarts.fill(run.index, run.index, run.index + (run.repetitions ?? 1));
          else if (run.sizePoints !== undefined) {
            sizedRows += run.repetitions ?? 1;
            if (run.sizePoints > 0 && !run.hidden && !run.outlineLevel && !run.collapsed && !hasRowStyle(run) &&
              (!baseline || (run.repetitions ?? 1) > (baseline.repetitions ?? 1))) baseline = run;
          }
        }
        if (kind === "rows") rowInfo = target; else columnInfo = target;
      }
      let implicitRowHeight = 12.75;
      for (const record of sheet.unsupportedRecords ?? []) {
        charge();
        if (record.kind !== "sheetFormatPr") continue;
        const node = metadataNode(record.data, charge);
        if (node?.name === "sheetFormatPr" && xlsxNamespaces.XL_NS_SS!.includes(node.namespace) && node.attributes.defaultRowHeight !== undefined)
          implicitRowHeight = Number(node.attributes.defaultRowHeight);
      }
      if (typeof sheet.view?.defaultRowHeight === "number") implicitRowHeight = sheet.view.defaultRowHeight;
      // Promote a baseline only when omitting it saves more rows than the
      // implicit-height exceptions needed to preserve gaps.
      const defaultRowHeight = baseline && (baseline.repetitions ?? 1) > rows - sizedRows ? baseline.sizePoints : undefined;
      const preserveGaps = defaultRowHeight !== undefined && defaultRowHeight !== implicitRowHeight;
      let rowExtent = -1;
      async function* rowExceptions() {
        let nextRow = 0;
        for await (const run of rowInfo.values()) {
          if (++axisWork % 64 === 0) { await yieldEventLoop(); context.signal.throwIfAborted(); }
          charge();
          if (preserveGaps && run.index > nextRow)
            yield { index: nextRow, repetitions: run.index - nextRow, sizePoints: implicitRowHeight };
          nextRow = run.index + (run.repetitions ?? 1);
          if (defaultRowHeight !== undefined && run.sizePoints === defaultRowHeight &&
            !run.hidden && !run.outlineLevel && !run.collapsed && !hasRowStyle(run)) continue;
          yield preserveGaps && run.sizePoints === undefined ? { ...run, sizePoints: implicitRowHeight } : run;
        }
        if (preserveGaps && nextRow < rows)
          yield { index: nextRow, repetitions: rows - nextRow, sizePoints: implicitRowHeight };
      }
      for await (const run of rowExceptions()) rowExtent = Math.max(rowExtent, run.index + (run.repetitions ?? 1) - 1);
      async function* expandedRows() {
        for await (const run of rowExceptions()) yield* expandAxes([run]);
      }
      const addresses = storage ? new IntegerTable(storage) : new Map<bigint, bigint>();
      const coordinate = (row: number, column: number) => BigInt(row) << 14n | BigInt(column);
      const borderExtent = odfBorderExtent(sheet, charge);
      let coordinateWork = 0;
      let inputCellCount = 0, usedRow = borderExtent?.endRow ?? 0, usedColumn = borderExtent?.endColumn ?? 0;
      for (const merge of sheet.merges ?? []) {
        usedRow = Math.max(usedRow, merge.endRow); usedColumn = Math.max(usedColumn, merge.endColumn);
      }
      for await (const cell of suppliedCells(sheet)) {
        if (++coordinateWork % 256 === 0) await yieldEventLoop();
        context.signal.throwIfAborted();
        if (!Number.isSafeInteger(cell.row) || !Number.isSafeInteger(cell.column) || cell.row >= rows || cell.column >= columns || cell.row < 0 || cell.column < 0)
          throw new SsconvertError("unsupported-feature", "Unsupported ssconvert feature: XLSX cell outside writer sheet limits");
        if (sourceCounts && inputCellCount >= sourceCounts.get(sheet.id)!)
          throw new SsconvertError("invalid-request", "XLSX source coordinates changed during replay");
        usedRow = Math.max(usedRow, cell.row); usedColumn = Math.max(usedColumn, cell.column);
        databaseTables.cell(sheet, cell);
        await addresses.set(coordinate(cell.row, cell.column), BigInt(inputCellCount++));
      }
      if (sourceCounts && inputCellCount !== sourceCounts.get(sheet.id))
        throw new SsconvertError("invalid-request", "XLSX source coordinates changed during replay");
      // Regions keep one template each. Their potentially millions of blank cells
      // are reconstructed from indexed coordinates during bounded traversal.
      const styled: Omit<Cell, "row" | "column">[] = [];
      let columnDefaultStyle = 0;
      async function* blankStyleExceptions(range: Range, style: number): AsyncGenerator<Range> {
        async function* columnExceptions(startRow: number, endRow: number): AsyncGenerator<Range> {
          let startColumn = range.startColumn;
          for await (const run of columnInfo.values()) {
            if (++axisWork % 64 === 0) { await yieldEventLoop(); context.signal.throwIfAborted(); }
            charge();
            const end = Math.min(range.endColumn, run.index + (run.repetitions ?? 1) - 1);
            if (end < startColumn) continue;
            if (run.index > range.endColumn) break;
            if (run.index > startColumn && !styles.equivalent(style, columnDefaultStyle))
              yield { startRow, endRow, startColumn, endColumn: run.index - 1 };
            const inherited = styleRecord(run.style) ? styles.register({ style: run.style! }) : columnDefaultStyle;
            if (!styles.equivalent(style, inherited))
              yield { startRow, endRow, startColumn: Math.max(startColumn, run.index), endColumn: end };
            startColumn = end + 1;
          }
          if (startColumn <= range.endColumn && !styles.equivalent(style, columnDefaultStyle))
            yield { startRow, endRow, startColumn, endColumn: range.endColumn };
        }
        let startRow = range.startRow;
        for await (const run of rowInfo.values()) {
          if (++axisWork % 64 === 0) { await yieldEventLoop(); context.signal.throwIfAborted(); }
          charge();
          const endRow = Math.min(range.endRow, run.index + (run.repetitions ?? 1) - 1);
          if (endRow < startRow) continue;
          if (run.index > range.endRow) break;
          if (!hasRowStyle(run)) continue;
          if (run.index > startRow) yield* columnExceptions(startRow, run.index - 1);
          if (!styles.equivalent(style, styles.register({ style: run.style! })))
            yield { ...range, startRow: Math.max(startRow, run.index), endRow };
          startRow = endRow + 1;
        }
        if (startRow <= range.endRow) yield* columnExceptions(startRow, range.endRow);
      }
      for (const record of sheet.unsupportedRecords ?? []) {
        charge();
        let regions = record.kind === "Styles" ? metadataNode(record.data, charge)?.children ?? [] : [];
        if (record.source === "Gnumeric_OpenCalc:openoffice" && ["table-cell", "covered-table-cell"].includes(record.kind) && record.disposition === "retained") {
          const data = odfObject(record.data), style = odfObject(data?.style);
          const node = metadataNode(style?.gnumeric, charge);
          if (node && typeof data?.row === "number" && typeof data.column === "number" && typeof data.rows === "number" && typeof data.columns === "number") {
            const endRow = data.row + data.rows - 1, endColumn = data.column + data.columns - 1;
            // ODS fills unused sheet tails with repeated blanks. Reconstruct
            // styles only inside the content and finite border extent.
            const lastRow = Math.min(endRow, usedRow);
            const lastColumn = Math.min(endColumn, usedColumn);
            if (data.row <= lastRow && data.column <= lastColumn) regions = [{
              name: "StyleRegion", attributes: { startRow: String(data.row), endRow: String(lastRow),
                startCol: String(data.column), endCol: String(lastColumn), ...(typeof data.format === "string" ? { Format: data.format } : {}) }, children: [node], text: "", namespace: ""
            }];
          }
        }
        for (const region of regions) {
          const a = region.attributes, node = region.children.find(n => n.name === "Style"); if (!node) continue;
          const r = { startRow: Number(a.startRow), endRow: Number(a.endRow), startColumn: Number(a.startCol), endColumn: Number(a.endCol) };
          validateRange(r);
          // Conditional rules are emitted separately and apply to future cells too.
          // Only a region with static formatting needs blank cell records.
          if (a.Format === undefined && Object.keys(node.attributes).length === 0 && node.children.length > 0 &&
              node.children.every(child => child.name === "Condition" || child.name === "Conditions")) continue;
          // A full-sheet baseline belongs on columns, rather than millions of empty cells.
          if (r.startRow === 0 && r.startColumn === 0 && r.endRow === rows - 1 && r.endColumn === columns - 1) {
            columnDefaultStyle = styles.register({ style: { gnumeric: node as unknown as ImportedValue } }); continue;
          }
          if (record.kind === "Styles" && (r.startRow === 0 && r.endRow === rows - 1 || r.startColumn === 0 && r.endColumn === columns - 1)) continue;
          const blank: Omit<Cell, "row" | "column"> = { value: { kind: "blank" }, format: a.Format ?? node.attributes.Format ?? "General", style: { gnumeric: node as unknown as ImportedValue } };
          // ODS repeats default blanks through interior gaps. Compare axis spans
          // before expanding coordinates, preserving explicit style overrides.
          const exceptions = record.source === "Gnumeric_OpenCalc:openoffice" && record.kind !== "Styles"
            ? blankStyleExceptions(r, styles.register(blank)) : [r];
          for await (const range of exceptions) {
            const count = (range.endRow - range.startRow + 1) * (range.endColumn - range.startColumn + 1);
            if (count > context.limits.cells) limit("styled cells");
            charge(count);
            const template = BigInt(inputCellCount + styled.length);
            styled.push(blank);
            for (let row = range.startRow; row <= range.endRow; row++) for (let column = range.startColumn; column <= range.endColumn; column++) {
              if (++coordinateWork % 256 === 0) await yieldEventLoop();
              context.signal.throwIfAborted();
              const key = coordinate(row, column);
              if (await addresses.get(key) === undefined) {
                if (++totalCells > context.limits.cells) limit("styled cells");
                await addresses.set(key, template);
              }
            }
          }
        }
      }
      async function* cells(): AsyncGenerator<Cell> {
        const entries = addresses instanceof Map ? [...addresses].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0) : addresses.entries();
        const cursor = source?.cells(sheet.id)[Symbol.asyncIterator](); let read = 0;
        try {
          for await (const [key, value] of entries) {
            if (++coordinateWork % 256 === 0) await yieldEventLoop();
            context.signal.throwIfAborted(); const index = Number(value);
            if (index >= inputCellCount) {
              yield { ...styled[index - inputCellCount]!, row: Number(key >> 14n), column: Number(key & 0x3fffn) };
            } else if (cursor) {
              const next = await cursor.next();
              if (next.done || index !== read++ || coordinate(next.value.row, next.value.column) !== key)
                throw new SsconvertError("invalid-request", "XLSX source coordinates changed during replay");
              yield next.value;
            } else yield sheet.cells[index]!;
          }
          if (cursor && !(await cursor.next()).done)
            throw new SsconvertError("invalid-request", "XLSX source coordinates changed during replay");
        } finally { await cursor?.return?.(); }
      }
      let endRow = 0, endColumn = 0, startRow = 0, startColumn = columns - 1, cellCount = 0;
      for await (const cell of cells()) {
        if (!cellCount++) startRow = cell.row;
        endRow = Math.max(endRow, cell.row); endColumn = Math.max(endColumn, cell.column); startColumn = Math.min(startColumn, cell.column);
      }
      for (const merge of sheet.merges ?? []) { endRow = Math.max(endRow, merge.endRow); endColumn = Math.max(endColumn, merge.endColumn); startRow = Math.min(startRow, merge.startRow); startColumn = Math.min(startColumn, merge.startColumn); }
      endRow = Math.max(endRow, rowExtent);
      endColumn = Math.max(endColumn, columnInfo.maximum);
      if (!cellCount && !sheet.merges?.length) startColumn = 0;
      const rangeText = (r: Range) => formatA1(r.startRow, r.startColumn) + (r.startRow === r.endRow && r.startColumn === r.endColumn ? "" : ":" + formatA1(r.endRow, r.endColumn));
      const dimension = rangeText({ startRow, startColumn, endRow, endColumn });
      async function* rowXml() {
        const cursor = cells(), axisCursor = expandedRows();
        let work = 0;
        try {
          let next = await cursor.next(), nextAxis = await axisCursor.next();
          while (!next.done || !nextAxis.done) {
            if (++work % 64 === 0) { await yieldEventLoop(); context.signal.throwIfAborted(); }
            const row = Math.min(next.done ? Infinity : next.value.row, nextAxis.done ? Infinity : nextAxis.value.index);
            const info = !nextAxis.done && nextAxis.value.index === row ? nextAxis.value : undefined;
            if (info) nextAxis = await axisCursor.next();
            async function* content() {
              while (!next.done && next.value.row === row) {
                const cell = next.value;
                charge(); const value = cell.formula ? cell.cachedResult ?? cell.value : cell.value;
                const valueFormat = value.kind === "number" ? value.format : undefined;
                // Missing s inherits row/column formatting; explicit zero overrides it.
                let style: number | undefined;
                if (cell.style || cell.format) style = styles.register(cell);
                else if (valueFormat !== undefined || value.kind === "string" && value.value.includes("\n")) {
                  const start = columnStarts[cell.column]!;
                  const column = rowStyle === undefined && start >= 0 ? await columnInfo.get(start) : undefined;
                  const inherited = rowStyle ?? (styleRecord(column?.style) ? styles.register({ style: column!.style! }) : columnDefaultStyle);
                  style = styles.register(cell, inherited);
                }
                // Value metadata belongs to the imported value, not its formatting.
                // Editing that cell must not attach the old rich error to its replacement.
                const importedValue = cell.style?.xlsxMetadataValue;
                const sameValue = importedValue && typeof importedValue === "object" && "kind" in importedValue &&
                  importedValue.kind === value.kind && (value.kind === "blank" || importedValue.value === value.value);
                const rawError = cellMetadata && sameValue && typeof cell.style?.xlsxMetadataRawError === "string"
                  ? cell.style.xlsxMetadataRawError : value.kind === "error" ? value.value : "";
                const stringKey = value.kind === "string" ? JSON.stringify([value.value, cell.richText ?? []]) : "";
                let type: string | undefined, body = "";
                charge(sheet.formulaGroups?.length ?? 0);
                const array = sheet.formulaGroups?.find(g => g.kind === "array" && g.range.startRow <= cell.row && g.range.endRow >= cell.row && g.range.startColumn <= cell.column && g.range.endColumn >= cell.column);
                const table = array && cell.row === array.range.startRow && cell.column === array.range.startColumn
                  ? writeDataTable(array, sheet.id, book, context) : undefined;
                if (table) body += xml("f", { ...table, ref: rangeText(array!.range) });
                else if (cell.formula && (!array || cell.row === array.range.startRow && cell.column === array.range.startColumn))
                  body += xml("f", { ...(array ? { t: "array", ref: rangeText(array.range) } : {}),
                    ...formulaSemanticsAttributes(array?.arrayStringLiterals ?? cell.arrayStringLiterals, true, cell.formula) },
                    escapeXlsx(encodeXlsxString(exportXlsxFormula(book, cell.formula, sheet, cell.row, cell.column, context, array?.arrayStringLiterals ?? cell.arrayStringLiterals, externalLinks))));
                const stringState = !cell.formula && value.kind === "string" ? await stringIndex.get(stringKey) ?? 0 : 0;
                if (value.kind === "string") {
                  if (cell.formula) { type = "str"; body += xml("v", {}, escapeXlsx(encodeXlsxString(value.value))); }
                  else if (stringState >= 2) {
                    sharedReferences++;
                    type = "s"; const id = stringState >= 3 ? stringState - 3 : sharedCount++;
                    if (stringState === 2) {
                      await stringIndex.set(stringKey, id + 3);
                      if (sharedTape) {
                        const text = xml("si", {}, writeRichString(value.value, cell.richText, xml, charge));
                        async function* content() { yield text; }
                        for await (const bytes of encodeTextStream(content(), "UTF-8", false, context)) {
                          if (bytes.length > context.limits.outputBytes - sharedTotal) limit("output bytes");
                          sharedTotal += bytes.length;
                          for (let offset = 0; offset < bytes.length;) {
                            const take = Math.min(sharedBuffer.length - sharedBytes, bytes.length - offset);
                            sharedBuffer.set(bytes.subarray(offset, offset + take), sharedBytes);
                            sharedBytes += take; offset += take;
                            if (sharedBytes === sharedBuffer.length) { await sharedTape.append([sharedBuffer], sharedBytes); sharedBytes = 0; }
                          }
                        }
                      } else shared.push({ ...cell, value });
                    }
                    body += xml("v", {}, String(id));
                  } else { type = "inlineStr"; body += xml("is", {}, writeRichString(value.value, cell.richText, xml, charge)); }
                } else if (value.kind !== "blank") {
                  type = value.kind === "boolean" ? "b" : value.kind === "error" ? "e" : undefined;
                  body += xml("v", {}, value.kind === "boolean" ? value.value ? "1" : "0" : value.kind === "number" ? gnumericNumber(value.value) : escapeXlsx(standardErrors.has(rawError) ? rawError : "#" + quoteFormulaString(rawError, '"', gnumericGrammar)));
                }
                yield xml("c", { r: formatA1(cell.row, cell.column), s: style, t: type,
                  vm: cellMetadata && sameValue && typeof cell.style?.xlsxValueMetadata === "string" ? cell.style.xlsxValueMetadata : undefined,
                  cm: cellMetadata && typeof cell.style?.xlsxCellMetadata === "string" ? cell.style.xlsxCellMetadata : undefined }, body);
                next = await cursor.next();
              }
            }
            const importedRow = metadataNode(info?.style?.gnumeric, charge);
            const optimal = odfChildren(info?.style?.odf).some(property => {
              charge();
              return odfObject(property)?.name === "table-row-properties" &&
                ["true", "1"].includes(odfAttributes(property, odfNamespaces.style)["use-optimal-row-height"] ?? "");
            });
            const rowStyle = info && hasRowStyle(info) ? styles.register({ style: info.style! }) : undefined;
            yield* xmlStream("row", { r: row + 1, s: rowStyle, customFormat: rowStyle === undefined ? undefined : 1, spans: `${startColumn + 1}:${endColumn + 1}`,
              customHeight: info?.sizePoints === undefined || optimal || info?.style?.xlsxCustomHeight === false || importedRow?.name === "RowInfo" && !Number(importedRow.attributes.HardSize) ? undefined : 1, ht: info?.sizePoints,
              collapsed: info?.collapsed ? 1 : undefined, hidden: info?.hidden ? 1 : undefined, outlineLevel: info?.outlineLevel || (info?.collapsed ? 0 : undefined) }, content());
          }
        } finally { await Promise.all([cursor.return(undefined), axisCursor.return(undefined)]); }
      }
      // Serialize rows before metadata to preserve style/shared-string registration
      // order. Only bounded encoded pieces stay resident while the tape is written.
      const rowTape = storage ? new ZipWriteChain(storage, 16384, context.signal, async signal => { signal.throwIfAborted(); }) : undefined;
      const bufferedRows: Uint8Array[] = [];
      const rowBuffer = new Uint8Array(16384); let rowBytes = 0;
      for await (const bytes of xmlStream("sheetData", {}, rowXml())) {
        if (!rowTape) { bufferedRows.push(bytes.slice()); continue; }
        for (let offset = 0; offset < bytes.length;) {
          const take = Math.min(rowBuffer.length - rowBytes, bytes.length - offset);
          rowBuffer.set(bytes.subarray(offset, offset + take), rowBytes);
          rowBytes += take; offset += take;
          if (rowBytes === rowBuffer.length) { await rowTape.append([rowBuffer], rowBytes); rowBytes = 0; }
        }
      }
      if (rowTape && rowBytes) await rowTape.append([rowBuffer.subarray(0, rowBytes)], rowBytes);
      async function* sheetData() {
        if (rowTape) yield* rowTape.read();
        else yield* bufferedRows;
      }
      const view = sheet.view?.gnumeric && typeof sheet.view.gnumeric === "object" && !Array.isArray(sheet.view.gnumeric)
        ? sheet.view.gnumeric as Readonly<Record<string, ImportedValue>> : {};
      const viewAttrs: Record<string, string | number | undefined> = { workbookViewId: 0,
        zoomScale: typeof sheet.view?.zoom === "number" && sheet.view.zoom !== 1 ? Math.round(sheet.view.zoom * 100) : undefined,
        tabSelected: index === active ? 1 : undefined };
      for (const [gnm, xlsx, invert] of [["DisplayFormulas", "showFormulas", false], ["HideZero", "showZeros", true], ["HideGrid", "showGridLines", true], ["HideColHeader", "showRowColHeaders", true], ["DisplayOutlines", "showOutlineSymbols", false], ["RTL_Layout", "rightToLeft", false]] as const)
        if (view[gnm] !== undefined) viewAttrs[xlsx] = (invert ? !Number(view[gnm]) : !!Number(view[gnm])) ? 1 : 0;
      const layout = metadataNode(sheet.unsupportedRecords?.find(record => { charge(); return record.kind === "SheetLayout"; })?.data, charge);
      const freeze = layout?.children.find(node => node.name === "FreezePanes");
      const scroll = parseA1(layout?.attributes.TopLeft ?? "A1");
      const origin = freeze ? parseA1(freeze.attributes.FrozenTopLeft ?? "A1") : scroll;
      const end = freeze ? parseA1(freeze.attributes.UnfrozenTopLeft ?? "A1") : origin;
      const xSplit = end.column - origin.column, ySplit = end.row - origin.row;
      if (xSplit < 0 || ySplit < 0) throw new SsconvertError("unsupported-feature", "Unsupported XLSX reversed frozen layout");
      if (origin.row || origin.column) viewAttrs.topLeftCell = formatA1(origin.row, origin.column);
      const activePane = xSplit ? ySplit ? "bottomRight" : "topRight" : ySplit ? "bottomLeft" : undefined;
      const pane = activePane ? xml("pane", { xSplit, ySplit, topLeftCell: formatA1(scroll.row, scroll.column), activePane, state: "frozen" }) : "";
      const selection = xml("selection", { pane: activePane, activeCell: "A1", sqref: "A1" });
      const metadataSheet = defaultRowHeight === undefined ? sheet : { ...sheet, view: { ...sheet.view, defaultRowHeight } };
      const metadata = await writeXlsxSheetMetadata(metadataSheet, index + 1, xml, context, namespace, exportXlsxFormula.bind(null, book), styles, charge, source?.cells(sheet.id), { rows: rowInfo.outline, columns: columnInfo.outline }, xlsxColumnWidthPoints);
      metadata.parts.push(...databaseTables.parts(sheet, xml, namespace));
      let cols = "", nextColumn = 0;
      let columnRun: { first: number; last: number; attributes: Attributes } | undefined;
      const appendColumn = (first: number, last: number, attributes: Attributes) => {
        charge(1 + Object.keys(attributes).length + (columnRun ? Object.keys(columnRun.attributes).length : 0));
        if (columnRun && columnRun.last + 1 === first &&
          Object.entries(attributes).every(([key, value]) => columnRun!.attributes[key] === value) &&
          Object.entries(columnRun.attributes).every(([key, value]) => attributes[key] === value)) {
          columnRun.last = last;
        } else {
          if (columnRun) cols += xml("col", { min: columnRun.first, max: columnRun.last, ...columnRun.attributes });
          columnRun = { first, last, attributes };
        }
      };
      for await (const c of columnInfo.values()) {
        const importedColumn = metadataNode(c.style?.gnumeric, charge);
        if (c.index > nextColumn && columnDefaultStyle) appendColumn(nextColumn + 1, c.index, { style: columnDefaultStyle });
        appendColumn(c.index + 1, c.index + (c.repetitions ?? 1), {
          style: styleRecord(c.style) ? styles.register(c.style ? { style: c.style } : {}) : columnDefaultStyle,
          width: typeof c.style?.xlsxWidth === "number" ? c.style.xlsxWidth : c.sizePoints === undefined ? undefined : c.sizePoints / xlsxColumnWidthPoints,
          customWidth: c.sizePoints === undefined || c.style?.xlsxCustomWidth === false || importedColumn?.name === "ColInfo" && !Number(importedColumn.attributes.HardSize) ? undefined : 1, hidden: c.hidden ? 1 : undefined, outlineLevel: c.outlineLevel || undefined, collapsed: c.collapsed ? 1 : undefined });
        nextColumn = c.index + (c.repetitions ?? 1);
      }
      if (nextColumn < columns && columnDefaultStyle) appendColumn(nextColumn + 1, columns, { style: columnDefaultStyle });
      if (columnRun) cols += xml("col", { min: columnRun.first, max: columnRun.last, ...columnRun.attributes });
      const rels: { id: string; type: string; target: string; external?: boolean }[] = [];
      const sheetPivots = pivots.sheet(sheet, index + 1);
      for (const part of sheetPivots.parts) await addPivot(part);
      for (const ref of sheetPivots.references) rels.push({ id: ref.id, type: relationships + "/pivotTable", target: "../" + ref.name });
      let drawing: string | undefined;
      const charts = odfCharts[index];
      if (charts) {
        drawing = `rId${rels.length + 1}`;
        rels.push({ id: drawing, type: relationships + "/drawing", target: "../" + charts.drawing });
        for (const part of charts.parts) await add(part.name, part.content, part.type);
      }
      let legacyDrawing: string | undefined;
      let tableParts = "";
      for (const part of metadata.parts) {
        const id = part.id ?? `rId${rels.length + 1}`; rels.push({ id, type: part.relation.startsWith("http://") ? part.relation : relationships + "/" + part.relation, target: "../" + part.name });
        if (part.relation === "vmlDrawing" && !part.id) legacyDrawing = id;
        if (part.relation === "table") tableParts += xml("tablePart", { "r:id": id });
        await add("xl/" + part.name, part.content, part.relation === "vmlDrawing" ? undefined : part.type);
      }
      let hyperlinks = "";
      for await (const cell of cells()) {
        const link = styleRecord(cell.style)?.children.find(n => n.name === "HyperLink"); if (!link) continue;
        let target = link.attributes.target; if (!target) continue;
        const isInternal = link.attributes.type === "GnmHLinkCurWB";
        const separator = target.indexOf("#"); const location = isInternal ? target : separator < 0 ? undefined : target.slice(separator + 1);
        if (!isInternal && separator >= 0) target = target.slice(0, separator);
        const id = `rId${rels.length + 1}`;
        if (!isInternal) rels.push({ id, type: relationships + "/hyperlink", target, external: true });
        hyperlinks += xml("hyperlink", { ref: formatA1(cell.row, cell.column), "r:id": isInternal ? undefined : id,
          location, tooltip: link.attributes.tip });
      }
      async function* worksheet() {
        yield metadata.properties;
        yield xml("dimension", { ref: dimension });
        yield xml("sheetViews", {}, xml("sheetView", viewAttrs, pane + selection));
        yield metadata.format; if (cols) yield xml("cols", {}, cols);
        yield* sheetData();
        yield metadata.protection; yield metadata.filters;
        if (sheet.merges?.length) yield xml("mergeCells", {}, sheet.merges.map(r => xml("mergeCell", { ref: rangeText(r) })).join(""));
        yield metadata.rules;
        if (hyperlinks) yield xml("hyperlinks", {}, hyperlinks);
        yield metadata.print;
        if (drawing) yield xml("drawing", { "r:id": drawing });
        if (legacyDrawing) yield xml("legacyDrawing", { "r:id": legacyDrawing });
        yield metadata.controls;
        if (tableParts) yield xml("tableParts", { count: metadata.parts.filter(part => part.relation === "table").length }, tableParts);
        yield metadata.extensions;
      }
      const sheetXml = xmlStream("worksheet", { xmlns: namespace, "xmlns:r": relationships, "xmlns:gnmx": "http://www.gnumeric.org/ext/spreadsheetml" }, worksheet());
      const partName = `worksheets/sheet${index + 1}.xml`;
      await add("xl/" + partName, sheetXml);
      if (rels.length) await add(`xl/worksheets/_rels/sheet${index + 1}.xml.rels`, relationshipXml(rels));
      const id = `rId${workbookRelations.length + 1}`; workbookRelations.push({ id, type: relationships + "/worksheet", target: partName });
      sheetNodes.push(xml("sheet", { name: sheet.name, sheetId: index + 1, "r:id": id, state: sheet.visibility === "very-hidden" ? "veryHidden" : sheet.visibility === "hidden" ? "hidden" : undefined }));
    }
    if (sharedCount) {
      if (sharedTape && sharedBytes) await sharedTape.append([sharedBuffer.subarray(0, sharedBytes)], sharedBytes);
      async function* strings() {
        if (sharedTape) { yield* sharedTape.read(); return; }
        for (const cell of shared) yield xml("si", {}, writeRichString(cell.value.kind === "string" ? cell.value.value : "", cell.richText, xml, charge));
      }
      await add("xl/sharedStrings.xml", xmlStream("sst", { xmlns: namespace, uniqueCount: sharedCount, count: sharedReferences }, strings()), "application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml");
      workbookRelations.push({ id: `rId${workbookRelations.length + 1}`, type: relationships + "/sharedStrings", target: "sharedStrings.xml" });
    }
    await add("xl/styles.xml", styles.serialize(), "application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml");
    workbookRelations.push({ id: `rId${workbookRelations.length + 1}`, type: relationships + "/styles", target: "styles.xml" });
    if (cellMetadata) {
      await add("xl/metadata.xml", cellMetadata.content, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheetMetadata+xml");
      workbookRelations.push({ id: `rId${workbookRelations.length + 1}`, type: relationships + "/sheetMetadata", target: "metadata.xml" });
      for (const part of cellMetadata.parts) {
        await add("xl/" + part.name, part.content, part.contentType);
        workbookRelations.push({ id: `rId${workbookRelations.length + 1}`, type: part.relationship, target: part.name });
      }
    }
    const personRecords = new Set<UnsupportedRecord>();
    for (const record of book.unsupportedRecords ?? []) {
      charge();
      if (record.kind !== "personList") continue;
      const node = metadataNode(record.data, charge);
      if (!node || node.namespace !== threadedNamespace || node.name.split(":").at(-1) !== "personList") continue;
      const name = `persons/person${personRecords.size + 1}.xml`;
      await add("xl/" + name, writeMetadataXml(node, xml, charge), "application/vnd.ms-excel.person+xml");
      workbookRelations.push({ id: `rId${workbookRelations.length + 1}`, type: threadedRelationships + "person", target: name });
      personRecords.add(record);
    }
    const theme = writeXlsxTheme(book, xml, charge);
    if (theme) {
      await add("xl/theme/theme1.xml", theme.content, "application/vnd.openxmlformats-officedocument.theme+xml");
      workbookRelations.push({ id: `rId${workbookRelations.length + 1}`, type: relationships + "/theme", target: "theme/theme1.xml" });
    }
    const properties = writeXlsxProperties(book, xml);
    const protection = writeXlsxWorkbookProtection(book, xml, charge);
    await add("docProps/app.xml", properties.app, "application/vnd.openxmlformats-officedocument.extended-properties+xml");
    await add("docProps/core.xml", properties.core, "application/vnd.openxmlformats-package.core-properties+xml");
    await add("docProps/custom.xml", properties.custom, "application/vnd.openxmlformats-officedocument.custom-properties+xml");
    let names = "";
    for (const name of book.names ?? []) {
      charge(); const index = name.sheet === undefined ? -1 : book.sheets.findIndex(s => s.id === name.sheet);
      if (name.sheet !== undefined && index < 0) continue;
      const sheet = book.sheets[index < 0 ? 0 : index]; if (!sheet) continue;
      names += xml("definedName", { name: unprefixedNames.has(name.name) ? "_xlnm." + name.name : name.name,
        hidden: name.name === "_FilterDatabase" ? 1 : undefined,
        localSheetId: index < 0 ? undefined : index, ...formulaSemanticsAttributes(name.arrayStringLiterals, true, name.expression, name.position ? { ...name.position, sheet: book.sheets.find(s => s.id === name.position!.sheet)?.name ?? name.position.sheet } : undefined) },
        escapeXlsx(encodeXlsxString(exportXlsxFormula(book, name.expression, sheet, 0, 0, context, name.arrayStringLiterals, externalLinks, name.position))));
    }
    for (const [index, sheet] of book.sheets.entries()) {
      for (const [name, expression] of [["Sheet_Title", '"' + sheet.name.split('"').join('""') + '"'], ["Print_Area", "#REF!"]])
        if (!book.names?.some(n => n.name === name && n.sheet === sheet.id))
          names += xml("definedName", { name: "_xlnm." + name, localSheetId: index }, escapeXlsx(encodeXlsxString(expression!)));
    }
    let externalReferences = "";
    for (const [target, link] of externalLinks.books) {
      let definitions = "";
      for (const [key, name] of link.names) {
        const definition = link.definitions.get(key);
        if (!definition) {
          await context.diagnostic?.({ code: "xlsx-write-loss", severity: "warning",
            message: `XLSX writer does not export definition for external name '${name.name}' in '${target}'` });
          continue;
        }
        const expression = exportXlsxFormula(book, definition.expression, book.sheets[0]!, 0, 0, context, false, externalLinks);
        charge(link.sheets.size);
        definitions += xml("definedName", { name: encodeXlsxString(definition.name), refersTo: encodeXlsxString(expression),
          sheetId: definition.sheet === undefined ? undefined : [...link.sheets.keys()].indexOf(foldSheetName(definition.sheet)) });
      }
      const filename = `externalLink${link.index}.xml`, id = `rId${workbookRelations.length + 1}`;
      workbookRelations.push({ id, type: relationships + "/externalLink", target: "externalLinks/" + filename });
      externalReferences += xml("externalReference", { "r:id": id });
      await add("xl/externalLinks/" + filename, xml("externalLink", { xmlns: namespace, "xmlns:r": relationships },
        xml("externalBook", { "r:id": "rId1" }, xml("sheetNames", {}, [...link.sheets.values()].map(sheet => xml("sheetName", { val: encodeXlsxString(sheet) })).join("")) + (definitions ? xml("definedNames", {}, definitions) : "") + externalLinks.cache(target, xml))),
        "application/vnd.openxmlformats-officedocument.spreadsheetml.externalLink+xml");
      await add("xl/externalLinks/_rels/" + filename + ".rels", relationshipXml([
        { id: "rId1", type: relationships + "/externalLinkPath", target, external: true }
      ]));
    }
    const pivotCaches = pivots.references.map(ref => {
      const id = `rId${workbookRelations.length + 1}`;
      workbookRelations.push({ id, type: relationships + "/pivotCacheDefinition", target: ref.name });
      return xml("pivotCache", { cacheId: ref.cacheId, "r:id": id });
    }).join("");
    await add("xl/workbook.xml", xml("workbook", { xmlns: namespace, "xmlns:r": relationships },
      xml("fileVersion", { lastEdited: 4, lowestEdited: 4, rupBuild: 3820 }) + xml("workbookPr", { date1904: book.dateSystem === "1904" ? 1 : 0 }) +
      protection.content + xml("bookViews", {}, xml("workbookView", { activeTab: active })) + xml("sheets", {}, sheetNodes.join("")) + (externalReferences ? xml("externalReferences", {}, externalReferences) : "") + xml("definedNames", {}, names) +
      xml("calcPr", { ...(book.fullPrecision === undefined ? {} : { fullPrecision: book.fullPrecision ? 1 : 0 }), calcMode: book.calculationMode === "manual" ? "manual" : "auto", iterate: book.iteration?.enabled === false ? 0 : 1,
        iterateCount: book.iteration?.maximum ?? 100, iterateDelta: book.iteration?.tolerance ?? 0.001 }) +
      (pivotCaches ? xml("pivotCaches", {}, pivotCaches) : "") +
      xml("webPublishing", { allowPng: 1, css: 0, ...(edition === "2006" ? { codePage: 1252 } : { characterSet: "UTF-8" }) })));
    await add("xl/_rels/workbook.xml.rels", relationshipXml(workbookRelations));
    // libgsf visits sibling package children in reverse creation order, including directories.
    interface ContentNode { type?: string; children: Map<string, ContentNode>; }
    const contentTree = new Map<string, ContentNode>();
    for (const part of types) {
      let tree = contentTree; const components = part.name.split("/");
      for (const [index, component] of components.entries()) {
        let node = tree.get(component); if (!node) { node = { children: new Map() }; tree.set(component, node); }
        if (index === components.length - 1) node.type = part.type;
        tree = node.children;
      }
    }
    function overrides(tree: typeof contentTree, prefix = ""): string {
      let result = "";
      for (const [name, node] of [...tree].reverse()) {
        const path = prefix + "/" + name;
        result += node.type ? xml("Override", { PartName: path, ContentType: node.type }) : overrides(node.children, path);
      }
      return result;
    }
    await add("[Content_Types].xml", xml("Types", { xmlns: "http://schemas.openxmlformats.org/package/2006/content-types" },
      [["rels", "application/vnd.openxmlformats-package.relationships+xml"], ["xlbin", "application/vnd.openxmlformats-officedocument.spreadsheetml.printerSettings"], ["xml", "application/xml"], ["vml", "application/vnd.openxmlformats-officedocument.vmlDrawing"]].map(([Extension, ContentType]) => xml("Default", { Extension, ContentType })).join("") +
      overrides(contentTree)));
    await add("_rels/.rels", relationshipXml([
      { id: "rId1", type: relationships + "/officeDocument", target: "xl/workbook.xml" },
      { id: "rId2", type: relationships + "/extended-properties", target: "docProps/app.xml" },
      { id: "rId3", type: packageRelationships + "/metadata/core-properties", target: "docProps/core.xml" },
      { id: "rId4", type: relationships + "/custom-properties", target: "docProps/custom.xml" }
    ]));
    for (const record of book.unsupportedRecords ?? []) {
      if (personRecords.has(record) || databaseTables.handled.has(record) || externalLinks.handled.has(record) || pivots.handled.has(record) || protection.handled.has(record) || record === theme?.record || record === differentialRecord || record === cellMetadata?.record || cellMetadata?.parts.some(part => part.record === record)) continue;
      const node = metadataNode(record.data, charge);
      const office = "urn:oasis:names:tc:opendocument:xmlns:office:1.0", meta = "urn:oasis:names:tc:opendocument:xmlns:meta:1.0";
      if (record.kind === "document-meta" && node?.namespace === office && node.children.length === 1 &&
        node.children[0]?.name === "meta" && node.children[0].namespace === office && node.children[0].children.every(field => {
          charge();
          if (field.children.length) return false;
          const key = field.namespace === meta ? field.name === "user-defined" ? field.attributes.name : field.name === "keyword" ? "dc:keywords" : "meta:" + field.name
            : field.namespace === "http://purl.org/dc/elements/1.1/" ? "dc:" + field.name : undefined;
          return key !== undefined && properties.exportedKeys.has(key);
        })) continue;
      await context.diagnostic?.({ code: "xlsx-write-loss", severity: "warning",
        message: `XLSX writer does not export workbook record '${record.kind}'` });
    }
    context.signal.throwIfAborted();
    if (staged) yield* staged.finish();
    else yield await zip.writeZipArchive({ entries, comment: new Uint8Array() }, bounds, context.signal);
    } catch (error) {
      try {
        context.signal.throwIfAborted();
        if (error instanceof CodecError && error.code === "resource-limit") limit("output package");
        throw error;
      } catch (cause) { failure = { error: cause }; throw cause; }
    } finally {
      await close().catch(error => {
        if (failure) throw new AggregateError([failure.error, error], "XLSX export and storage cleanup failed");
        throw error;
      });
    }
  };
}
function exportXlsxFormula(book: Workbook, source: string, sheet: Sheet, row: number, column: number, context: CapabilityContext, arrayStringLiterals = false, externalLinks?: XlsxExternalLinkWriter, sourcePosition?: ParsePosition): string {
  const position = { sheet: sheet.id, row, column };
  let work = 0;
  const onWork = () => {
    context.signal.throwIfAborted();
    if (++work > (context.limits.workbookNodes ?? Infinity))
      throw new SsconvertError("resource-limit", "ssconvert XLSX formula node limit exceeded");
  };
  const parsed = parseExpression(source.startsWith("=") || source.startsWith("of:=") ? source : "=" + source, { maximumDepth: context.limits.formulaDepth, position: sourcePosition ?? position, arrayStringLiterals,
    workbook: book, signal: context.signal, maximumLength: context.limits.workbookTextBytes ?? context.limits.outputBytes,
    maximumNodes: context.limits.workbookNodes ?? Infinity });
  if (!parsed.ok) throw new SsconvertError("unsupported-feature", "Unsupported ssconvert feature: unparsed XLSX formula");
  // Defined names are parsed at their source base cell but XLSX stores them at A1.
  const document = expandIndexSheetAreas(parsed.document, onWork);
  const result = serializeExpression({ ...document, position }, excelGrammar, false, true, { relativeSheets: "fixed",
    ...(externalLinks ? { externalReference: node => externalLinks.reference(node, position), externalName: node => externalLinks.name(node) } : {}) });
  return result.startsWith("=") ? result.slice(1) : result;
}
