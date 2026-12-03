import { appendIncrementalRevision, cosDict, cosString, decodePdfString, dictGet, parseCosDocument, PdfError, type PdfCosString } from "@poe-code/pdf-ast";
import { parseXmlSteps, type XmlElement } from "@poe-code/safe-fs/xml";
import type { MetadataTag, TagAssignment } from "./png.js";
import { exiftoolRegistry } from "./registry.js";
import type { Resources } from "./resources.js";

const encoder = new TextEncoder();
const latin1Decoder = new TextDecoder("latin1");

const FIXED_LEN_LITS = (() => {
  const a = new Uint8Array(288);
  a.fill(8, 0, 144);
  a.fill(9, 144, 256);
  a.fill(7, 256, 280);
  a.fill(8, 280, 288);
  return a;
})();
const FIXED_LEN_DISTS = new Uint8Array(32).fill(5);
const CLEN_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
const LEN_BASE = [
  3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131,
  163, 195, 227, 258,
];
const LEN_EXTRA = [
  0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0,
];
const DIST_BASE = [
  1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049,
  3073, 4097, 6145, 8193, 12289, 16385, 24577,
];
const DIST_EXTRA = [
  0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13,
];

function buildHuffman(lengths: Uint8Array): { counts: Uint16Array; symbols: Uint16Array } {
  const counts = new Uint16Array(16);
  for (let i = 0; i < lengths.length; i++) {
    const l = lengths[i]!;
    if (l > 0 && l < 16) counts[l] = (counts[l] ?? 0) + 1;
  }
  const offsets = new Uint16Array(16);
  let sum = 0;
  for (let len = 1; len < 16; len++) {
    offsets[len] = sum;
    sum += counts[len]!;
  }
  const symbols = new Uint16Array(lengths.length);
  for (let sym = 0; sym < lengths.length; sym++) {
    const l = lengths[sym]!;
    if (l > 0) {
      const idx = offsets[l]!;
      symbols[idx] = sym;
      offsets[l] = idx + 1;
    }
  }
  return { counts, symbols };
}

export function inflateDeflateRaw(src: Uint8Array, startOffset = 0): Uint8Array {
  let bitPos = startOffset * 8;
  const readBits = (n: number): number => {
    let val = 0;
    for (let i = 0; i < n; i++) {
      const byteIdx = bitPos >>> 3;
      if (byteIdx >= src.length) throw new Error("EOF");
      val |= ((src[byteIdx]! >>> (bitPos & 7)) & 1) << i;
      bitPos++;
    }
    return val;
  };
  const decodeSym = (huff: { counts: Uint16Array; symbols: Uint16Array }): number => {
    let code = 0;
    let first = 0;
    let index = 0;
    for (let len = 1; len < 16; len++) {
      code |= readBits(1);
      const count = huff.counts[len]!;
      if (code - count < first) return huff.symbols[index + (code - first)]!;
      index += count;
      first += count;
      first <<= 1;
      code <<= 1;
    }
    throw new Error("Invalid Huffman code");
  };

  const out: number[] = [];
  let bfinal = 0;
  while (!bfinal) {
    bfinal = readBits(1);
    const btype = readBits(2);
    if (btype === 0) {
      bitPos = (bitPos + 7) & ~7;
      const byteIdx = bitPos >>> 3;
      const len = src[byteIdx]! | (src[byteIdx + 1]! << 8);
      bitPos += 32;
      const start = bitPos >>> 3;
      for (let i = 0; i < len; i++) out.push(src[start + i]!);
      bitPos += len * 8;
    } else if (btype === 1 || btype === 2) {
      let litHuff: { counts: Uint16Array; symbols: Uint16Array };
      let distHuff: { counts: Uint16Array; symbols: Uint16Array };
      if (btype === 1) {
        litHuff = buildHuffman(FIXED_LEN_LITS);
        distHuff = buildHuffman(FIXED_LEN_DISTS);
      } else {
        const hlit = readBits(5) + 257;
        const hdist = readBits(5) + 1;
        const hclen = readBits(4) + 4;
        const clen = new Uint8Array(19);
        for (let i = 0; i < hclen; i++) clen[CLEN_ORDER[i]!] = readBits(3);
        const codeHuff = buildHuffman(clen);
        const lengths = new Uint8Array(hlit + hdist);
        let idx = 0;
        while (idx < lengths.length) {
          const sym = decodeSym(codeHuff);
          if (sym < 16) lengths[idx++] = sym;
          else if (sym === 16) {
            const rep = readBits(2) + 3;
            const prev = lengths[idx - 1] ?? 0;
            for (let r = 0; r < rep; r++) lengths[idx++] = prev;
          } else if (sym === 17) {
            idx += readBits(3) + 3;
          } else {
            idx += readBits(7) + 11;
          }
        }
        litHuff = buildHuffman(lengths.subarray(0, hlit));
        distHuff = buildHuffman(lengths.subarray(hlit));
      }
      while (true) {
        const sym = decodeSym(litHuff);
        if (sym === 256) break;
        if (sym < 256) {
          out.push(sym);
        } else {
          const lenIdx = sym - 257;
          const length = LEN_BASE[lenIdx]! + readBits(LEN_EXTRA[lenIdx]!);
          const distSym = decodeSym(distHuff);
          const dist = DIST_BASE[distSym]! + readBits(DIST_EXTRA[distSym]!);
          for (let i = 0; i < length; i++) {
            out.push(out[out.length - dist]!);
          }
        }
      }
    } else {
      throw new Error("Invalid block type");
    }
  }
  return new Uint8Array(out);
}

function tryInflatePdfStream(rawSlice: Uint8Array): Uint8Array | undefined {
  if (rawSlice.length >= 2 && (rawSlice[0]! & 0x0f) === 8 && ((rawSlice[0]! << 8) + rawSlice[1]!) % 31 === 0) {
    try {
      return inflateDeflateRaw(rawSlice, 2);
    } catch {
      // Fall through to raw deflate
    }
  }
  try {
    return inflateDeflateRaw(rawSlice, 0);
  } catch {
    return undefined;
  }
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

function encodePdfString(value: string): PdfCosString {
  if ([...value].every(char => char >= " " && char <= "~")) return cosString(value);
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

function normalizeXmpDate(raw: string): string {
  const value = raw.trim();
  const date = value.slice(0, 10).split("-");
  if ((date.length !== 2 && date.length !== 3) || date[0]!.length !== 4 || date[1]!.length !== 2 || (date.length === 3 && date[2]!.length !== 2)
    || date.some(part => [...part].some(char => char < "0" || char > "9"))
    || (value.length > 10 && value[10] !== "T") || Number.isNaN(Date.parse(value))) return raw;
  return date.join(":") + (value.length > 10 ? ` ${value.slice(11)}` : "");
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
  pageCount: number;
  encrypted: boolean;
  mayHaveXmp: boolean;
  info: Map<string, string>;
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
  let mayHaveXmp = false;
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
      // Metadata may be compressed, malformed, or hidden inside an object stream.
      // Writing XMP is unsupported even when its active stream is readable.
      if (name === "Metadata" || name === "ObjStm") mayHaveXmp = true;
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

  let pageCount = 0;
  const dictRe = /<<([\s\S]*?)>>/g;
  let dm: RegExpExecArray | null;
  while ((dm = dictRe.exec(text)) !== null) {
    const body = dm[1]!;
    if (/\/Type\s*\/Pages\b/.test(body)) {
      const cm = /\/Count\s+(\d+)/.exec(body);
      if (cm) {
        const c = Number(cm[1]);
        if (c > pageCount) pageCount = c;
      }
    }
  }
  if (!pageCount) {
    const leafMatches = text.match(/\/Type\s*\/Page\b(?!s)/g);
    pageCount = leafMatches ? leafMatches.length : 1;
  }

  let document: ReturnType<typeof parseCosDocument> | undefined;
  if (!encrypted) {
    try {
      document = parseCosDocument(bytes, {
        recovery: "repair",
        maxDecompressedBytes: resources.limits.maxDecodedBytes,
        maxRecursionDepth: 128,
      });
    } catch (error) {
      if (!(error instanceof PdfError) || error.code !== "E_PARSE") throw error;
    }
  }
  const info = new Map<string, string>();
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
      const dictionary = reference && document?.resolve(reference);
      if (dictionary?.kind === "dict") {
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
    const data = candidate.flate ? tryInflatePdfStream(candidate.stream) : candidate.stream;
    if (!data) continue;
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
    if (tag && !xmp.some(item => item.name === tag) && value && (!encrypted || tag === "CreateDate" || tag === "ModifyDate")) {
      const group = namespace === "http://ns.adobe.com/pdf/1.3/" ? "XMP-pdf"
        : namespace === "http://ns.adobe.com/xap/1.0/" ? "XMP-xmp" : "XMP-dc";
      xmp.push({ ...makeTag(tag, tag === "CreateDate" || tag === "ModifyDate" ? normalizeXmpDate(value) : value), group, ...(listValues && listValues.length > 1 ? { listValues } : {}) });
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

  const catalogVersion = rootRef === undefined ? undefined : objects.get(rootRef)?.version;
  return { version, catalogVersion, pageCount, info, xmp, encrypted, mayHaveXmp, postScriptCreator };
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
  if (!encrypted) tags.push(makeTag("PageCount", String(pageCount)));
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

  for (const a of assignments) {
    if (a.name.toLowerCase() === "all") {
      throw new Error(
        "PDF parser/writer not yet supported; metadata deletion retains historical revisions and never guarantees redaction"
      );
    }
    const canonical = exiftoolRegistry.tags.find((t) => t.toLowerCase() === a.name.toLowerCase()) ?? a.name;
    if (!pdfWriteTags.has(canonical)) {
      throw new Error("Tag write not yet supported: " + a.name);
    }
  }

  const { info, encrypted, mayHaveXmp } = parsePdfStructure(bytes, resources);
  if (encrypted) throw new Error("Encrypted PDF metadata is not supported");
  if (mayHaveXmp && assignments.some(a => ["title", "author", "producer"].includes(a.name.toLowerCase()))) {
    throw new Error("PDF Title/Author/Producer edits with XMP or compressed objects are not supported; no metadata was changed");
  }

  let modified = false;
  for (const a of assignments) {
    const canonical = exiftoolRegistry.tags.find((t) => t.toLowerCase() === a.name.toLowerCase()) ?? a.name;
    const stored = info.get(canonical) ?? "";
    const current = canonical === "CreateDate" || canonical === "ModifyDate" ? normalizePdfDate(stored) : stored;
    let nextValue: string | undefined;

    if (a.operation === "set") {
      nextValue = a.value;
    } else if (a.operation === "add") {
      nextValue = current ? `${current}, ${a.value}` : a.value;
    } else if (a.operation === "remove") {
      if (a.value === "" || current === a.value) {
        nextValue = "";
      } else {
        continue;
      }
    }

    if (nextValue !== undefined && nextValue !== current) {
      modified = true;
      if (nextValue === "") info.delete(canonical);
      else info.set(canonical, nextValue);
    }
  }

  if (!modified) return bytes;

  const document = parseCosDocument(bytes, { recovery: "repair", maxDecompressedBytes: resources.limits.maxDecodedBytes, maxRecursionDepth: 128 });
  const value = cosDict(Object.fromEntries(Array.from(info.entries()).map(([key, value]) => {
    const encoded = encodePdfString(key === "CreateDate" || key === "ModifyDate" ? encodePdfDate(value) : value);
    return [key === "CreateDate" ? "CreationDate" : key === "ModifyDate" ? "ModDate" : key, encoded];
  })));
  document.infoRef = document.allocateObject(value);
  return appendIncrementalRevision(bytes, document, [{
    objectNumber: document.infoRef.objectNumber, generationNumber: 0, value,
  }]);
}
