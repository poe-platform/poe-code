import { appendIncrementalRevisionChunks, cosName, cosStream, prepareEncryptedCosDocumentSteps, serializeCosDocument, type PdfIndirectObject, cosDict, cosString, decodePdfString, dictDelete, dictGet, dictSet, parseCosDocument, PdfError, PdfMemoryBudget, type PdfCosDict, type PdfCosString } from "@poe-code/pdf-ast";
import { editXmp, inspectXmp } from "./xmp.js";
import { RustInflater } from "safe-bash-byte-codec-engine";
import type { MetadataTag, TagAssignment } from "./png.js";
import { exiftoolRegistry } from "./registry.js";
import { ResourceLimitError, type Resources } from "./resources.js";
import { editPdfKeywords } from "./pdf-keywords.js";

const encoder = new TextEncoder();
const latin1Decoder = new TextDecoder("latin1");

function tryInflatePdfStream(input: Uint8Array, resources: Resources): Uint8Array | undefined {
  const zlib = input.length >= 2 && (input[0]! & 0x0f) === 8 && ((input[0]! << 8) + input[1]!) % 31 === 0;
  // A valid raw stored block can resemble a zlib header. Retry only malformed
  // codec results; resource and cancellation exceptions escape without retry.
  for (const bits of zlib ? [15, -15] : [-15]) {
    const codec = new RustInflater(bits, {
      reserve(bytes) {
        resources.admit("retained", bytes);
        // Retained admission is cumulative for the operation, not live memory.
        return () => {};
      },
    });
    const chunks: Uint8Array[] = [];
    let offset = 0;
    let size = 0;
    let complete = false;
    try {
      for (;;) {
        const capacity = Math.min(4096, resources.limits.maxDecodedBytes - resources.usage.decoded);
        const compressed = input.subarray(offset, offset + 4096);
        resources.admit("work", compressed.length + capacity + 1);
        resources.admit("retained", capacity + 64);
        resources.admit("decoded", capacity);
        const output = new Uint8Array(capacity);
        const step = codec.push(compressed, output);
        // Reserve before inflation, then settle unused capacity. Actual expanded
        // bytes remain charged even if a later block or checksum is malformed.
        resources.usage.decoded -= capacity - step.written;
        offset += step.read;
        if (step.written) {
          chunks.push(output.subarray(0, step.written));
          size += step.written;
        }
        if (step.status === 1) { complete = true; break; }
        if (step.status !== 0 && step.status !== -5) break;
        if (!capacity) resources.admit("decoded", 1);
        if (!step.read && !step.written) break;
      }
      if (!complete) continue;
      resources.admit("retained", size);
      resources.admit("work", size);
      const result = new Uint8Array(size);
      let at = 0;
      for (const chunk of chunks) { result.set(chunk, at); at += chunk.length; }
      return result;
    } finally { codec.close(); }
  }
  return undefined;
}

export const pdfWriteTags = new Set([
  "Title",
  "Author",
  "Subject",
  "Keywords",
  "Creator",
  "Producer",
  "Description",
  "Comment",
  "Copyright",
  "ModifyDate",
  "CreateDate",
]);

function makeTag(name: string, value: string, index = 0, instance = 0): MetadataTag {
  return {
    name,
    rawName: name,
    value,
    raw: encoder.encode(value),
    chunkType: "iTXt",
    index,
    group: "PDF",
    instance,
    offset: 0,
  };
}

function decodePdfLiteralString(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (ch !== "\\") {
      out += ch;
      continue;
    }
    const next = raw[++i];
    if (next === undefined) break;
    if (next === "n") out += "\n";
    else if (next === "r") out += "\r";
    else if (next === "t") out += "\t";
    else if (next === "b") out += "\b";
    else if (next === "f") out += "\f";
    else if (next >= "0" && next <= "7") {
      let oct = next;
      if (raw[i + 1] && raw[i + 1]! >= "0" && raw[i + 1]! <= "7") oct += raw[++i]!;
      if (raw[i + 1] && raw[i + 1]! >= "0" && raw[i + 1]! <= "7") oct += raw[++i]!;
      out += String.fromCharCode(parseInt(oct, 8));
    } else {
      out += next;
    }
  }
  return out;
}

function decodePdfHexString(hex: string): string {
  const clean = hex.replace(/\s+/g, "");
  const padded = clean.length % 2 === 1 ? clean + "0" : clean;
  const bytes = new Uint8Array(padded.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(padded.slice(i * 2, i * 2 + 2), 16) || 0;
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    let str = "";
    for (let i = 2; i + 1 < bytes.length; i += 2) {
      str += String.fromCharCode((bytes[i]! << 8) | bytes[i + 1]!);
    }
    return str;
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}

function encodePdfString(value: string, resources: Resources): PdfCosString {
  resources.admit("work", value.length);
  let ascii = true;
  for (let i = 0; i < value.length; i++) {
    if (value.charCodeAt(i) < 32 || value.charCodeAt(i) > 126) { ascii = false; break; }
  }
  resources.admit("retained", (ascii ? value.length : 2 + value.length * 2) + 128);
  if (ascii) return cosString(value);
  const bytes = new Uint8Array(2 + value.length * 2);
  bytes.set([0xfe, 0xff]);
  for (let i = 0; i < value.length; i++) {
    bytes[2 + i * 2] = value.charCodeAt(i) >>> 8;
    bytes[3 + i * 2] = value.charCodeAt(i) & 0xff;
  }
  return { ...cosString(bytes), format: "hex" };
}

function normalizePdfDate(raw: string): string {
  const m =
    /^D:(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?(?:([Z+-])(?:(\d{2})'?(?:(\d{2})'?)?)?)?/.exec(
      raw.trim()
    );
  if (!m) return raw;
  const yyyy = m[1]!;
  const mm = m[2] ?? "01";
  const dd = m[3] ?? "01";
  const hh = m[4] ?? "00";
  const min = m[5] ?? "00";
  const ss = m[6] ?? "00";
  const sign = m[7];
  const tzh = m[8] ?? "00";
  const tzm = m[9] ?? "00";
  const tz = !sign ? "" : sign === "Z" ? "Z" : `${sign}${tzh}:${tzm}`;
  return `${yyyy}:${mm}:${dd} ${hh}:${min}:${ss}${tz}`;
}

// Preserve PDF scalars verbatim, including timezone and omitted date components.
// Assignments and XMP fallbacks use ExifTool or ISO presentation syntax.
function encodePdfDate(value: string): string {
  if (value.startsWith("D:")) return value;
  let date = "";
  let offset = "";
  let fraction = false;
  for (const char of value.trim()) {
    if (char === "+" || (char === "-" && date.length >= 8)) {
      offset = char;
    } else if (char >= "0" && char <= "9") {
      if (offset) offset += char;
      else if (!fraction) date += char;
    } else if (char === "." && date.length === 14 && !offset && !fraction) {
      // PDF Info has whole-second precision; retain the timezone after the fraction.
      fraction = true;
    } else if (char === "Z") {
      offset = "Z";
    } else if (!":- T'".includes(char)) {
      return value;
    }
  }
  if (![4, 6, 8, 10, 12, 14].includes(date.length)) return value;
  if (offset && offset !== "Z") {
    if (offset.length !== 3 && offset.length !== 5) return value;
    offset = offset.slice(0, 3) + "'" + (offset.slice(3) || "00") + "'";
  }
  return "D:" + date + offset;
}


function readBalancedLiteralString(text: string, openParenIndex: number): { raw: string; endIndex: number } {
  let depth = 0;
  let i = openParenIndex;
  for (; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === "\\") {
      i++;
      continue;
    }
    if (ch === "(") {
      depth++;
    } else if (ch === ")") {
      depth--;
      if (depth === 0) {
        return { raw: text.slice(openParenIndex + 1, i), endIndex: i + 1 };
      }
    }
  }
  return { raw: text.slice(openParenIndex + 1), endIndex: text.length };
}

function parsePdfStructure(bytes: Uint8Array, resources: Resources): {
  version: string;
  catalogVersion: string | undefined;
  pageCount: number | undefined;
  encrypted: boolean;
  info: Map<string, string>;
  infoDictionary: PdfCosDict | undefined;
  xmp: MetadataTag[];
  postScriptCreator: string | undefined;
} {
  const text = latin1Decoder.decode(bytes);
  if (!text.startsWith("%PDF-")) {
    throw new Error("Invalid PDF header");
  }
  // Scan PDF tokens, not string/comment/stream contents. Names may use #xx escapes.
  const objects = new Map<string, { metadata?: string; stream?: Uint8Array; flate?: boolean; version?: string }>();
  const xmlStreams: string[] = [];
  let rootRef: string | undefined;
  let object: { metadata?: string; stream?: Uint8Array; flate?: boolean; version?: string } | undefined;
  let depth = 0;
  const tokens: string[] = [];
  const token = (value: string): void => {
    if (value === "<<" || value === "[") depth++;
    if (value === ">>" || value === "]") depth--;
    if (value === "obj" && tokens.length >= 2) {
      object = {};
      resources.admit("retained", 256);
      objects.set(`${tokens.at(-2)} ${tokens.at(-1)}`, object);
      depth = 0;
    } else if (value === "endobj" || value === "trailer") {
      object = undefined;
      depth = 0;
    } else if (value === "R" && depth === 1) {
      const key = tokens.at(-3);
      const ref = `${tokens.at(-2)} ${tokens.at(-1)}`;
      if (key === "/Root") rootRef = ref;
      if (key === "/Metadata" && object) object.metadata = ref;
    } else if (depth === 1 && tokens.at(-1) === "/Version" && value.startsWith("/") && object) {
      object.version = value.slice(1);
    } else if (value === "/FlateDecode" && object) {
      object.flate = true;
    }
    tokens.push(value);
    if (tokens.length > 3) tokens.shift();
  };
  let encrypted = false;
  const delimiters = "\0\t\n\f\r ()<>[]{}/%";
  let postScriptCreator: string | undefined;
  for (let i = 0; i < text.length;) {
    const ch = text[i]!;
    if (ch === "%") {
      while (i < text.length && text[i] !== "\n" && text[i] !== "\r") i++;
    } else if (ch === "(") {
      token("string");
      i = readBalancedLiteralString(text, i).endIndex;
    } else if (ch === "<" && text[i + 1] !== "<") {
      token("string");
      const end = text.indexOf(">", i + 1);
      i = end < 0 ? text.length : end + 1;
    } else if (ch === "<" && text[i + 1] === "<") {
      token("<<");
      i += 2;
    } else if (ch === ">" && text[i + 1] === ">") {
      token(">>");
      i += 2;
    } else if (ch === "/") {
      let name = "";
      for (i++; i < text.length && !delimiters.includes(text[i]!); i++) {
        if (text[i] === "#" && i + 2 < text.length) {
          const hex = text.slice(i + 1, i + 3);
          if ([...hex].every(c => "0123456789abcdefABCDEF".includes(c))) {
            name += String.fromCharCode(parseInt(hex, 16));
            i += 2;
            continue;
          }
        }
        name += text[i];
      }
      token("/" + name);
      if (name === "Encrypt") encrypted = true;
    } else if (delimiters.includes(ch)) {
      if (ch === "[" || ch === "]") token(ch);
      i++;
    } else {
      const start = i;
      while (i < text.length && !delimiters.includes(text[i]!)) i++;
      const value = text.slice(start, i);
      token(value);
      if (value === "stream") {
        const end = text.indexOf("endstream", i);
        if (end >= 0) {
          const stream = text.slice(i, end).trimStart();
          let dataStart = i;
          if (text[dataStart] === "\r") dataStart++;
          if (text[dataStart] === "\n") dataStart++;
          if (object) object.stream = bytes.subarray(dataStart, end);
          if (stream.startsWith("%!PS-Adobe-")) {
            for (const line of stream.split("\r").join("\n").split("\n")) {
              if (line === "%%EndComments" || (line && !line.startsWith("%"))) break;
              if (line.startsWith("%%Creator:")) {
                const creator = line.slice("%%Creator:".length).trim();
                if (creator && creator !== "(atend)") postScriptCreator = creator;
                break;
              }
            }
          }
        }
        i = end < 0 ? text.length : end + "endstream".length;
      }
    }
  }
  const versionMatch = /^%PDF-(\d+\.\d+)/.exec(text);
  const version = versionMatch?.[1] ?? "1.7";

  let pageCount: number | undefined;
  let document: ReturnType<typeof parseCosDocument> | undefined;
  if (!encrypted) {
    try {
      document = parseCosDocument(bytes, {
        recovery: "repair",
        maxDecompressedBytes: resources.limits.maxDecodedBytes,
        maxRecursionDepth: 128,
      });
      // The active page-tree root owns Count. Never scan content or recurse
      // through Kids: unrelated dictionaries and cyclic trees cannot supply it.
      resources.admit("work", 3);
      const catalog = document.resolveDict(document.rootRef);
      const pages = catalog && document.resolveDict(dictGet(catalog, "Pages"));
      const count = pages && document.resolve(dictGet(pages, "Count"));
      if (count?.kind === "number" && Number.isSafeInteger(count.value) && count.value >= 0) pageCount = count.value;
    } catch (error) {
      if (!(error instanceof PdfError) || error.code !== "E_PARSE") throw error;
    }
  }
  const info = new Map<string, string>();
  let infoDictionary: PdfCosDict | undefined;
  const infoRefs = [...text.matchAll(/\/Info\s+(\d+)\s+\d+\s+R/g)];
  // Missing or unresolved Info must not expose unrelated dictionaries as metadata.
  let infoSourceText = "";
  if (!encrypted && infoRefs.length > 0) {
    const activeObjNum = infoRefs.at(-1)![1]!;
    const objMatches = [...text.matchAll(new RegExp(`(?:^|[\\r\\n])\\s*${activeObjNum}\\s+0\\s+obj\\b([\\s\\S]*?)endobj`, "g"))];
    if (objMatches.length > 0) infoSourceText = objMatches.at(-1)![1]!;
    try {
      // Incomplete fragments retain best-effort standalone reads. For complete
      // PDFs, the xref selects the active Info, including object-stream entries.
      const reference = document?.revisions.length ? document.infoRef
        : document?.trailer && dictGet(document.trailer, "Info");
      const dictionary = document?.resolve(reference ?? document.infoRef);
      if (dictionary?.kind === "dict") {
        infoDictionary = dictionary;
        infoSourceText = "";
        for (const entry of dictionary.entries) {
          const name = entry.key.decoded;
          const key = name === "ModDate" ? "ModifyDate" : name === "CreationDate" ? "CreateDate" : name;
          if ((pdfWriteTags.has(key) || key === "PDFVersion") && entry.value.kind === "string") {
            resources.admit("decoded", entry.value.bytes.length);
            info.set(key, decodePdfString(entry.value));
          }
        }
      }
    } catch (error) {
      if (!(error instanceof PdfError) || error.code !== "E_PARSE") throw error;
    }
  }
  // No password authentication is supported here; never inspect protected Info.
  const infoScanText = encrypted ? "" : infoSourceText;
  // Resolve the current catalog before considering XMP. Superseded revisions and
  // unrelated XML streams cannot supply document metadata. Header-only fragments
  // without a Root retain the existing best-effort stream inspection.
  const metadataRef = rootRef === undefined ? undefined : objects.get(rootRef)?.metadata;
  // Complete PDFs use the active xref, including catalogs stored in ObjStm.
  // Keep the token fallback only for fragments and unauthenticated encrypted PDFs.
  if (document?.revisions.length) {
    const catalog = document.resolveDict(document.rootRef);
    const metadata = catalog && document.resolve(dictGet(catalog, "Metadata"));
    if (metadata?.kind === "stream") {
      const data = document.decodeStream(metadata);
      resources.admit("decoded", data.length);
      resources.admit("work", data.length);
      xmlStreams.push(new TextDecoder().decode(data).trim());
    }
  }
  const candidates = document?.revisions.length ? []
    : rootRef === undefined ? objects.values() : [metadataRef ? objects.get(metadataRef) : undefined];
  for (const candidate of candidates) {
    if (!candidate?.stream || (encrypted && candidate.flate)) continue;
    const data = candidate.flate ? tryInflatePdfStream(candidate.stream, resources) : candidate.stream;
    if (!data) continue;
    resources.admit("retained", data.length * 4);
    resources.admit("work", data.length);
    const xml = new TextDecoder().decode(data).trim();
    if (xml.startsWith("<")) xmlStreams.push(xml);
  }

  const keyRegex =
    /\/(Title|Author|Subject|Keywords|Creator|Producer|Description|Comment|Copyright|ModifyDate|CreateDate|ModDate|CreationDate|PDFVersion)\s*/g;
  let km: RegExpExecArray | null;
  while ((km = keyRegex.exec(infoScanText)) !== null) {
    const rawKey = km[1]!;
    const key = rawKey === "ModDate" ? "ModifyDate" : rawKey === "CreationDate" ? "CreateDate" : rawKey;
    const afterKey = keyRegex.lastIndex;
    const nextChar = infoScanText[afterKey];
    if (nextChar === "(") {
      const { raw, endIndex } = readBalancedLiteralString(infoScanText, afterKey);
      const decoded = decodePdfLiteralString(raw);
      info.set(key, decoded);
      keyRegex.lastIndex = endIndex;
    } else if (nextChar === "<" && infoScanText[afterKey + 1] !== "<") {
      const closeAngle = infoScanText.indexOf(">", afterKey + 1);
      if (closeAngle > afterKey) {
        const decoded = decodePdfHexString(infoScanText.slice(afterKey + 1, closeAngle));
        info.set(key, decoded);
        keyRegex.lastIndex = closeAngle + 1;
      }
    }
  }

  const xmp = inspectXmp(xmlStreams, resources).filter(tag => !encrypted || tag.name === "CreateDate" || tag.name === "ModifyDate");

  const catalogVersion = rootRef === undefined ? undefined : objects.get(rootRef)?.version;
  return { version, catalogVersion, pageCount, info, infoDictionary, xmp, encrypted, postScriptCreator };
}

export function inspectPdf(bytes: Uint8Array, resources: Resources): { readonly tags: readonly MetadataTag[] } {
  resources.admit("work", bytes.length * 4 + 256);
  resources.admit("decoded", bytes.length + 256);
  const { version, catalogVersion, pageCount, info, xmp, encrypted, postScriptCreator } = parsePdfStructure(bytes, resources);
  const tags: MetadataTag[] = [
    { ...makeTag("FileType", "PDF"), group: "File" },
    { ...makeTag("MIMEType", "application/pdf"), group: "File" },
  ];

  tags.push({ ...makeTag("PDFVersion", version), rawName: "%PDF" });
  if (pageCount !== undefined) tags.push(makeTag("PageCount", String(pageCount)));
  tags.push(...xmp);

  for (const key of [
    "PDFVersion",
    "Title",
    "Author",
    "Subject",
    "Keywords",
    "Creator",
    "Producer",
    "Description",
    "Comment",
    "Copyright",
    "ModifyDate",
    "CreateDate",
  ]) {
    const val = info.get(key);
    if (val !== undefined && val !== "") {
      tags.push(makeTag(key, key === "CreateDate" || key === "ModifyDate" ? normalizePdfDate(val) : val));
    }
  }

  if (catalogVersion) tags.push({ ...makeTag("PDFVersion", catalogVersion), rawName: "Version" });

  if (!encrypted && postScriptCreator !== undefined) {
    tags.push({ ...makeTag("Creator", postScriptCreator), group: "PostScript" });
  }

  resources.admit("retained", tags.length * 128);
  return { tags };
}

export function editPdf(
  bytes: Uint8Array,
  assignments: readonly TagAssignment[],
  resources: Resources
): Uint8Array {
  resources.admit("work", bytes.length * 6 + assignments.length * 128);
  resources.admit("decoded", bytes.length + 512);

  const all = assignments.length === 1 && assignments[0]!.name.toLowerCase() === "all" && assignments[0]!.operation === "set" && assignments[0]!.value === "";
  for (const a of assignments) {
    const canonical = exiftoolRegistry.tags.find(t => t.toLowerCase() === a.name.toLowerCase()) ?? a.name;
    if (!all && !pdfWriteTags.has(canonical)) throw new Error("Tag write not yet supported: " + a.name);
  }
  const memoryBudget = new PdfMemoryBudget(Infinity, {
    reserve(size) {
      resources.admit("retained", size);
      // ExifTool counts cumulative allocation, even after the PDF arena retires.
      return () => {};
    },
  });
  try {
    resources.admit("retained", assignments.length * 256);
    const document = parseCosDocument(bytes, { memoryBudget, recovery: "repair", maxDecompressedBytes: resources.limits.maxDecodedBytes - resources.usage.decoded, maxRecursionDepth: 128 });
    const catalog = document.resolveDict(document.rootRef);
    if (!catalog) throw new Error("PDF catalog is missing");
    const infoReference = document.revisions.length ? document.infoRef : document.trailer && dictGet(document.trailer, "Info");
    const infoDictionary = document.resolveDict(infoReference);
    document.infoRef = infoReference?.kind === "ref" ? infoReference : undefined;
    const info = new Map<string, string>();
    for (const entry of infoDictionary?.entries ?? []) {
      if (entry.value.kind !== "string") continue;
      resources.admit("decoded", entry.value.bytes.length * 2);
      resources.admit("retained", entry.value.bytes.length * 2 + 64);
      const name = entry.key.decoded;
      info.set(name === "CreationDate" ? "CreateDate" : name === "ModDate" ? "ModifyDate" : name, decodePdfString(entry.value));
    }
    const changes = new Map<string, string>();
    const keywords = assignments.filter(a => a.name.toLowerCase() === "keywords");
    if (keywords.length) {
      const current = info.get("Keywords") ?? "";
      const nextValue = editPdfKeywords(current, keywords, resources);
      if (nextValue !== current) changes.set("Keywords", nextValue);
    }
    for (const a of assignments) {
      const canonical = exiftoolRegistry.tags.find((t) => t.toLowerCase() === a.name.toLowerCase()) ?? a.name;
      if (canonical === "Keywords") continue;
      const stored = info.get(canonical) ?? "";
      const current = canonical === "CreateDate" || canonical === "ModifyDate" ? normalizePdfDate(stored) : stored;
      let nextValue: string | undefined;

      if (a.operation === "set") {
        nextValue = a.value;
      } else if (a.operation === "add") {
        if (current) resources.admit("retained", (current.length + a.value.length + 2) * 2);
        nextValue = current ? `${current}, ${a.value}` : a.value;
      } else if (a.operation === "remove") {
        if (a.value === "" || current === a.value) {
          nextValue = "";
        } else {
          continue;
        }
      }

      if (nextValue !== undefined && nextValue !== current) {
        changes.set(canonical, nextValue);
        if (nextValue === "") info.delete(canonical);
        else info.set(canonical, nextValue);
      }
    }

    const updated: PdfIndirectObject[] = [];
    const metadataRef = dictGet(catalog, "Metadata");
    if (all) {
      if (infoDictionary?.entries.length) {
        const value = cosDict({});
        document.infoRef = document.allocateObject(value);
        updated.push(document.objects.get(document.infoRef.objectNumber)!);
      }
      if (metadataRef) {
        dictDelete(catalog, "Metadata");
        updated.push(document.objects.get(document.rootRef.objectNumber)!);
      }
    } else {
      const metadata = document.resolve(metadataRef);
      // Synchronize even when Info already matches: XMP may still contain stale values.
      const xmpAssignments = assignments.flatMap(assignment => {
        const canonical = exiftoolRegistry.tags.find(t => t.toLowerCase() === assignment.name.toLowerCase()) ?? assignment.name;
        return ["Title", "Author", "Producer"].includes(canonical) ? [{ name: canonical, operation: "set" as const, value: changes.get(canonical) ?? info.get(canonical) ?? "" }] : [];
      });
      if (metadataRef && xmpAssignments.length) {
        if (metadata?.kind !== "stream") throw new Error("PDF Metadata reference is not a stream");
        const xml = document.decodeStream(metadata);
        resources.admit("decoded", xml.length);
        resources.admit("retained", xml.length * 2);
        const output = resources.usage.output;
        const edited = editXmp(xml, xmpAssignments, resources);
        // Embedded XMP is staged memory; the PDF writer charges its emitted bytes.
        resources.usage.output = output;
        const value = cosStream(edited, { dict: cosDict({ Type: cosName("Metadata"), Subtype: cosName("XML") }), compress: false });
        const reference = document.allocateObject(value);
        dictSet(catalog, "Metadata", reference);
        updated.push(document.objects.get(reference.objectNumber)!, document.objects.get(document.rootRef.objectNumber)!);
      }
      if (changes.size) {
        const value = infoDictionary ?? cosDict({});
        for (const [key, nextValue] of changes) {
          const name = key === "CreateDate" ? "CreationDate" : key === "ModifyDate" ? "ModDate" : key;
          if (nextValue === "") dictDelete(value, name);
          else dictSet(value, name, encodePdfString(key === "CreateDate" || key === "ModifyDate" ? encodePdfDate(nextValue) : nextValue, resources));
        }
        document.infoRef = document.allocateObject(value);
        updated.push(document.objects.get(document.infoRef.objectNumber)!);
      }
    }
    if (!updated.length) return bytes;
    if (document.encryption) {
      // Reuse the authenticated key, permissions and encryption dictionary. A full
      // serialization is required because the incremental writer emits plaintext.
      const preparation = prepareEncryptedCosDocumentSteps(document, { encryption: document.encryption });
      let step = preparation.next();
      while (!step.done) { resources.admit("work", 64); step = preparation.next(); }
      const result = serializeCosDocument({ ...step.value, maxOutputBytes: resources.limits.maxOutputBytes - resources.usage.output, maxRecursionDepth: 128 });
      resources.admit("output", result.length);
      return result;
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (const chunk of appendIncrementalRevisionChunks(bytes, document, updated, { signal: resources.signal, maxOutputBytes: resources.limits.maxOutputBytes - resources.usage.output, maxRecursionDepth: 128 })) {
      resources.admit("output", chunk.length);
      resources.admit("retained", 64);
      resources.admit("work", chunk.length);
      chunks.push(chunk);
      size += chunk.length;
    }
    resources.admit("retained", size);
    const result = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.length; }
    return result;
  } catch (error) {
    if (error instanceof PdfError && error.code === "E_LIMIT") throw new ResourceLimitError(error.message);
    throw error;
  } finally { memoryBudget.close(); }
}
