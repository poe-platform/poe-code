import { parseXmlSteps } from "@poe-code/safe-fs/xml";
import { inspectWebp } from "./webp.js";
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
    return inspectWebp(bytes, resources, composite);
  }

  // 2. ZIP-based Document Containers (DOCX, PPTX, XLSX, ODT, ODS, ODP, EPUB)
  const isZip = bytes.byteLength >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
  if (isZip || ["DOCX", "PPTX", "XLSX", "ODT", "ODS", "ODP", "EPUB"].includes(extension)) {
    if (!isZip) throw new Error(`Invalid or corrupted ${extension} archive`);
    // Standard selection reports the first local member's compression. Reading
    // this fixed header never decodes the member's document content.
    if (bytes.byteLength >= 30) {
      resources.admit("work", 30);
      const header = new DataView(bytes.buffer, bytes.byteOffset, 30);
      if (30 + header.getUint16(26, true) + header.getUint16(28, true) <= bytes.byteLength) {
        const method = header.getUint16(8, true);
        resources.admit("retained", 256);
        tags.push({ ...makeTag("ZipCompression", String(method), "ZIP", idx++),
          printValue: method === 0 ? "None" : method === 8 ? "Deflated" : `Unknown (${method})` });
      }
    }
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

    // The ordinary projection reports the first local member, regardless of
    // central-directory order. Its name does not require inflating its body.
    if (bytes.byteLength >= 30) {
      const nameLength = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint16(26, true);
      if (30 + nameLength <= bytes.byteLength) {
        resources.admit("work", nameLength * 2 + 1);
        resources.admit("decoded", nameLength * 2);
        resources.admit("retained", nameLength * 5 + 160);
        const name = new TextDecoder().decode(bytes.subarray(30, 30 + nameLength));
        tags.push(makeTag("ZipFileName", name, "ZIP", idx++));
      }
    }

    const metadataNames = fileType === "EPUB" ? [epubRootfile(entries, resources)]
      : ["docProps/core.xml", "docProps/app.xml", "docProps/custom.xml", "meta.xml"];
    for (const name of metadataNames) {
      if (!name) continue;
      const data = readZipMetadata(entries.get(name), resources);
      if (!data) continue;
      const office = fileType !== "EPUB" && name.startsWith("docProps/");
      const elements = [parseMetadataXml(data, resources, name === "docProps/custom.xml")];
      for (const element of elements) {
        resources.admit("work", element.localName.length + element.children.length + 1);
        for (const child of element.children) elements.push(child);
        let names = Object.hasOwn(xmlMetadataTags, element.localName) ? xmlMetadataTags[element.localName] : undefined;
        if (name === "docProps/custom.xml" && element.localName === "property"
          && element.namespace === "http://schemas.openxmlformats.org/officeDocument/2006/custom-properties") {
          resources.admit("work", element.attributes.length);
          const label = element.attributes.find(attribute => attribute.name === "name")?.value;
          if (!label) continue;
          resources.admit("work", label.length * 2);
          resources.admit("decoded", label.length * 2);
          resources.admit("retained", label.length * 4);
          let customName = "", wordStart = true;
          for (const char of label) {
            if (char >= "a" && char <= "z" || char >= "A" && char <= "Z" || char >= "0" && char <= "9" || char === "-" || char === "_") {
              customName += wordStart ? char.toUpperCase() : char;
            }
            wordStart = char === " ";
          }
          names = customName ? [customName] : undefined;
        }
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
        const custom = name === "docProps/custom.xml" && element.localName === "property";
        const text = (custom ? element.children[0]?.text ?? "" : element.text).trim();
        const value = listValues ? listValues.join(", ") : office ? decodeOfficeText(text, resources) : text;
        if (!value) continue;
        for (const tagName of names) {
          resources.admit("work", value.length + tagName.length * 4 + 10);
          resources.admit("decoded", value.length * 3);
          resources.admit("retained", value.length * 8 + 160);
          const group = name === "docProps/core.xml" && tagName === "Title"
            && element.namespace === "http://purl.org/dc/elements/1.1/" ? "XMP-dc" : "XML";
          const tag = { ...makeTag(tagName, value, group, idx++), ...(listValues && listValues.length > 1 ? { listValues } : {}) };
          if (name === "docProps/core.xml" && ["CreateDate", "ModifyDate", "LastPrinted"].includes(tagName)) {
            // OOXML dates use ValueConv, so -n and # also get EXIF separators.
            // Keep the XML bytes and timezone suffix intact.
            resources.admit("work", value.length * 2);
            resources.admit("retained", value.length * 4);
            tag.value = value.slice(0, 10).replaceAll("-", ":") + value.slice(10).replace("T", " ");
          }
          if (office && ["ScaleCrop", "LinksUpToDate", "SharedDoc", "HyperlinksChanged"].includes(tagName)) {
            if (value === "true") tag.printValue = "Yes";
            else if (value === "false") tag.printValue = "No";
          }
          if (office && !custom && element.localName === "TotalTime") {
            // OOXML stores minutes; ExifTool's ConvertTimeSpan leaves zero and
            // nonnumeric text unchanged. Keep value/raw for -n and # selectors.
            resources.admit("work", value.length * 2 + 64);
            resources.admit("decoded", 128);
            resources.admit("retained", 256);
            const minutes = Number(value), seconds = minutes * 60;
            if (Number.isFinite(seconds) && minutes !== 0 && Number.parseFloat(value) === minutes) {
              tag.printValue = seconds < 60 ? `${seconds} seconds`
                : seconds < 3600 ? `${Math.trunc(minutes)} minute${seconds === 60 ? "" : "s"}`
                  : seconds < 86400 ? `${(minutes / 60).toFixed(1)} hours`
                    : `${(minutes / 1440).toFixed(1)} days`;
            }
          }
          tags.push(tag);
        }
      }
    }
    return { tags };
  }
  return undefined;
}
