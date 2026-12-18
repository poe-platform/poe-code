import { parseXmlSteps } from "@poe-code/safe-fs/xml";
import { xmlMetadataTags } from "./registry.js";
import { ByteCodecError, createByteCodec } from "@poe-code/compression";
import type { MetadataTag } from "./png.js";
import type { Resources } from "./resources.js";

const openDocumentTypes: Readonly<Record<string, string>> = {
  "application/vnd.oasis.opendocument.text": "ODT",
  "application/vnd.oasis.opendocument.spreadsheet": "ODS",
  "application/vnd.oasis.opendocument.presentation": "ODP",
};

function makeTag(name: string, value: string, group: string, index: number): MetadataTag {
  return {
    name,
    rawName: name,
    value,
    group,
    chunkType: group,
    index,
    instance: 0,
    offset: 0,
    raw: new TextEncoder().encode(value),
  };
}

function decodeOfficeText(value: string, resources: Resources): string {
  // Four lookahead digits per character, plus the final join. Replacements
  // consume the original escape once, so _x005f_x0041_ stays literal _x0041_.
  resources.admit("work", value.length * 6);
  let parts: string[] | undefined;
  let start = 0;
  for (let index = 0; index + 6 < value.length; index++) {
    if (value[index] !== "_" || value[index + 1] !== "x" || value[index + 6] !== "_") continue;
    let code = 0;
    for (let digit = index + 2; digit < index + 6; digit++) {
      const char = value.charCodeAt(digit);
      const hex = char >= 48 && char <= 57 ? char - 48
        : char >= 65 && char <= 70 ? char - 55
          : char >= 97 && char <= 102 ? char - 87 : -1;
      if (hex < 0) { code = -1; break; }
      code = code * 16 + hex;
    }
    if (code < 0) continue;
    if (!parts) {
      resources.admit("decoded", value.length * 2);
      resources.admit("retained", value.length * 4 + 64);
      parts = [];
    }
    resources.admit("retained", 128);
    parts.push(value.slice(start, index), String.fromCharCode(code));
    index += 6;
    start = index + 1;
  }
  if (!parts) return value;
  resources.admit("retained", 64);
  parts.push(value.slice(start));
  return parts.join("");
}

function inflateZipMetadata(input: Uint8Array, resources: Resources): Uint8Array {
  let decoding = false;
  const codec = createByteCodec({
    direction: "decode", format: "raw",
    chunkSize: Math.max(1, Math.min(4096, resources.limits.maxDecodedBytes - resources.usage.decoded)),
    memoryBudget: {
      reserve(bytes) {
        // The constructor reserves decoder storage; subsequent reservations precede
        // each output allocation and bounded decoder step (at most 64 KiB input).
        if (decoding) resources.admit("decoded", bytes);
        resources.admit("work", bytes + (decoding ? Math.min(input.length, 65536) : 0));
        resources.admit("retained", bytes);
        return () => {}; // Resources measures cumulative admission, not live storage.
      },
    },
  });
  decoding = true;
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (const chunk of codec.push(input, true)) {
      resources.admit("retained", 64);
      chunks.push(chunk);
      length += chunk.length;
    }
    resources.admit("retained", length);
    resources.admit("work", length);
    const result = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.length; }
    return result;
  } finally {
    codec.close();
  }
}

interface ZipEntry { readonly method: number; readonly data: Uint8Array; }

function readZipEntries(bytes: Uint8Array, resources: Resources): Map<string, ZipEntry> {
  const entries = new Map<string, ZipEntry>();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.byteLength - 22; i >= Math.max(0, bytes.byteLength - 65557); i--) {
    resources.admit("work", 1);
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd >= 0) {
    const count = view.getUint16(eocd + 10, true);
    let cdOffset = view.getUint32(eocd + 16, true);
    for (let i = 0; i < count && cdOffset + 46 <= bytes.byteLength; i++) {
      if (view.getUint32(cdOffset, true) !== 0x02014b50) break;
      const method = view.getUint16(cdOffset + 10, true);
      const compSize = view.getUint32(cdOffset + 20, true);
      const nameLen = view.getUint16(cdOffset + 28, true);
      const extraLen = view.getUint16(cdOffset + 30, true);
      const commentLen = view.getUint16(cdOffset + 32, true);
      const localOffset = view.getUint32(cdOffset + 42, true);
      resources.admit("work", 64 + nameLen);
      resources.admit("retained", nameLen * 2);
      const name = new TextDecoder().decode(bytes.subarray(cdOffset + 46, cdOffset + 46 + nameLen));
      cdOffset += 46 + nameLen + extraLen + commentLen;
      if (localOffset + 30 <= bytes.byteLength && view.getUint32(localOffset, true) === 0x04034b50) {
        const lNameLen = view.getUint16(localOffset + 26, true);
        const lExtraLen = view.getUint16(localOffset + 28, true);
        const dataStart = localOffset + 30 + lNameLen + lExtraLen;
        if (dataStart + compSize <= bytes.byteLength) {
          resources.admit("retained", 64);
          entries.set(name, { method, data: bytes.subarray(dataStart, dataStart + compSize) });
        }
      }
    }
  }
  return entries;
}

function readZipMetadata(entry: ZipEntry | undefined, resources: Resources): Uint8Array | undefined {
  if (!entry) return undefined;
  if (entry.method === 0) {
    resources.admit("decoded", entry.data.length);
    resources.admit("retained", entry.data.length);
    resources.admit("work", entry.data.length);
    return entry.data;
  }
  if (entry.method === 8) {
    try { return inflateZipMetadata(entry.data, resources); }
    catch (error) {
      resources.signal.throwIfAborted();
      if (!(error instanceof ByteCodecError)) throw error;
      // Only malformed compressed metadata is optional.
    }
  }
  return undefined;
}

function parseMetadataXml(data: Uint8Array, resources: Resources, retainContent = false) {
  resources.admit("decoded", data.length * 2);
  // Manifest attributes and ordered content need additional retained storage.
  resources.admit("retained", data.length * (retainContent ? 32 : 8));
  const parser = parseXmlSteps(new TextDecoder().decode(data), {
    retainContent,
    onElement() { resources.admit("retained", 256); },
  });
  let step = parser.next();
  while (!step.done) {
    resources.admit("work", step.value);
    step = parser.next();
  }
  return step.value;
}

function epubRootfile(entries: Map<string, ZipEntry>, resources: Resources): string | undefined {
  const data = readZipMetadata(entries.get("META-INF/container.xml"), resources);
  if (!data) return undefined;
  const root = parseMetadataXml(data, resources, true);
  const namespace = "urn:oasis:names:tc:opendocument:xmlns:container";
  if (root.localName !== "container" || root.namespace !== namespace) return undefined;
  resources.admit("work", root.children.length);
  const files = root.children.find(child => child.localName === "rootfiles" && child.namespace === namespace);
  if (!files) return undefined;
  resources.admit("work", files.children.length);
  const file = files.children.find(child => child.localName === "rootfile" && child.namespace === namespace);
  if (!file) return undefined;
  resources.admit("work", file.attributes.length);
  return file.attributes.find(attribute => attribute.name === "full-path")?.value;
}

export function inspectContainerOrWebp(bytes: Uint8Array, extension: string, resources: Resources, composite = true): { tags: MetadataTag[] } | undefined {
  const tags: MetadataTag[] = [];
  let idx = 0;

  // 1. WebP ("RIFF....WEBP")
  if (
    bytes.byteLength >= 16 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    resources.admit("work", bytes.byteLength);
    tags.push(makeTag("FileType", "WEBP", "File", idx++));
    tags.push(makeTag("MIMEType", "image/webp", "File", idx++));
    let width = 0;
    let height = 0;
    const chunkFourCC = String.fromCharCode(bytes[12]!, bytes[13]!, bytes[14]!, bytes[15]!);
    if (chunkFourCC === "VP8 " && bytes.byteLength >= 30) {
      width = ((bytes[26]! | (bytes[27]! << 8)) & 0x3fff);
      height = ((bytes[28]! | (bytes[29]! << 8)) & 0x3fff);
    } else if (chunkFourCC === "VP8L" && bytes.byteLength >= 25) {
      const b0 = bytes[21]!, b1 = bytes[22]!, b2 = bytes[23]!, b3 = bytes[24]!;
      width = 1 + (((b1 & 0x3f) << 8) | b0);
      height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
    } else if (chunkFourCC === "VP8X") {
      if (bytes.byteLength < 30) throw new Error("Invalid or truncated WebP VP8X header");
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const riffEnd = 8 + view.getUint32(4, true);
      const chunkLength = view.getUint32(16, true);
      if (chunkLength < 10 || 20 + chunkLength + (chunkLength & 1) > riffEnd || riffEnd > bytes.byteLength) {
        throw new Error("Invalid or truncated WebP VP8X chunk");
      }
      // Bound the 32-bit print conversion and tag storage before allocating them.
      resources.admit("work", 32);
      resources.admit("decoded", 512);
      resources.admit("retained", 4096);
      const flags = view.getUint32(20, true);
      const names = ["[0]", "Animation", "XMP", "EXIF", "Alpha", "ICC Profile"];
      const values: string[] = [];
      for (let bit = 0; bit < 32; bit++) {
        if (flags & (1 << bit)) values.push(names[bit] ?? `[${bit}]`);
      }
      tags.push({ ...makeTag("WebP_Flags", String(flags), "RIFF", idx++), printValue: values.join(", ") || "(none)" });
      width = 1 + (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16));
      height = 1 + (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16));
    }
    if (width > 0 && height > 0) {
      tags.push(makeTag("ImageWidth", String(width), "RIFF", idx++));
      tags.push(makeTag("ImageHeight", String(height), "RIFF", idx++));
      if (composite) tags.push(makeTag("ImageSize", `${width}x${height}`, "Composite", idx++));
    }
    return { tags };
  }

  // 2. ZIP-based Document Containers (DOCX, PPTX, XLSX, ODT, ODS, ODP, EPUB)
  const isZip = bytes.byteLength >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
  if (isZip || ["DOCX", "PPTX", "XLSX", "ODT", "ODS", "ODP", "EPUB"].includes(extension)) {
    if (!isZip) throw new Error(`Invalid or corrupted ${extension} archive`);
    const entries = readZipEntries(bytes, resources);
    const mimeData = readZipMetadata(entries.get("mimetype"), resources);
    if (mimeData) {
      resources.admit("decoded", mimeData.length * 2);
      resources.admit("retained", mimeData.length * 4);
      resources.admit("work", mimeData.length);
    }
    const mimeEntry = mimeData ? new TextDecoder().decode(mimeData).trim() : "";
    let fileType = extension;
    let mimeType = "application/zip";
    if (Object.hasOwn(openDocumentTypes, mimeEntry)) {
      fileType = openDocumentTypes[mimeEntry]!;
      mimeType = mimeEntry;
    } else if (entries.has("word/document.xml") || extension === "DOCX") {
      fileType = "DOCX";
      mimeType = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    } else if (entries.has("ppt/presentation.xml") || extension === "PPTX") {
      fileType = "PPTX";
      mimeType = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
    } else if (entries.has("xl/workbook.xml") || extension === "XLSX") {
      fileType = "XLSX";
      mimeType = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    } else if (extension === "ODT") {
      fileType = "ODT";
      mimeType = "application/vnd.oasis.opendocument.text";
    } else if (mimeEntry === "application/epub+zip" || entries.has("META-INF/container.xml") || extension === "EPUB") {
      fileType = "EPUB";
      mimeType = "application/epub+zip";
    }
    tags.push(makeTag("FileType", fileType, "File", idx++));
    tags.push(makeTag("MIMEType", mimeType, "File", idx++));

    const metadataNames = fileType === "EPUB" ? [epubRootfile(entries, resources)]
      : ["docProps/core.xml", "docProps/app.xml", "meta.xml"];
    for (const name of metadataNames) {
      if (!name) continue;
      const data = readZipMetadata(entries.get(name), resources);
      if (!data) continue;
      const office = fileType !== "EPUB" && (name === "docProps/core.xml" || name === "docProps/app.xml");
      const elements = [parseMetadataXml(data, resources)];
      for (const element of elements) {
        resources.admit("work", element.localName.length + element.children.length + 1);
        for (const child of element.children) elements.push(child);
        const names = Object.hasOwn(xmlMetadataTags, element.localName) ? xmlMetadataTags[element.localName] : undefined;
        if (!names) continue;
        let listValues: string[] | undefined;
        const vector = element.children.find(child => child.localName === "vector");
        if (vector) {
          listValues = [];
          const items = [...vector.children].reverse();
          while (items.length) {
            const item = items.pop()!;
            resources.admit("work", item.text.length + item.children.length + 1);
            if (item.children.length) {
              for (let index = item.children.length - 1; index >= 0; index--) items.push(item.children[index]!);
            } else {
              const text = item.text.trim();
              listValues.push(office ? decodeOfficeText(text, resources) : text);
            }
          }
        }
        const text = element.text.trim();
        const value = listValues ? listValues.join(", ") : office ? decodeOfficeText(text, resources) : text;
        if (!value) continue;
        for (const tagName of names) {
          resources.admit("work", value.length + tagName.length * 4 + 10);
          resources.admit("decoded", value.length * 3);
          resources.admit("retained", value.length * 8 + 160);
          const tag = { ...makeTag(tagName, value, "XML", idx++), ...(listValues ? { listValues } : {}) };
          if (office && ["ScaleCrop", "LinksUpToDate", "SharedDoc", "HyperlinksChanged"].includes(tagName)) {
            if (value === "true") tag.printValue = "Yes";
            else if (value === "false") tag.printValue = "No";
          }
          tags.push(tag);
        }
      }
    }
    return { tags };
  }
  return undefined;
}
