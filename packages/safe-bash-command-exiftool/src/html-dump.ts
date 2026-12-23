import { escapeValue } from "./escaping.js";
import { inspectExif } from "./jpeg-exif.js";
import { isExif, segments } from "./jpeg.js";
import type { Resources } from "./resources.js";

/** A structural byte view: JPEG payloads stay opaque, EXIF uses the metadata parser. */
export function renderHtmlDump(bytes: Uint8Array, file: string, offset: true | number, resources: Resources): string {
  const parts = segments(bytes, resources);
  const exif = parts.find(isExif);
  const origin = offset === true ? (exif ? exif.end - exif.payload.length + 6 : 0) : offset;
  const blocks: { start: number; end: number; label: string; entry: boolean }[] = [];
  const add = (start: number, length: number, label: string, entry = false): void => {
    resources.admit("work", label.length + 32);
    resources.admit("retained", label.length * 4 + 128);
    if (start < 0 || length < 0 || start > bytes.length - length) throw new Error("Invalid JPEG dump range");
    blocks.push({ start, end: start + length, label, entry });
  };
  add(0, 2, "JPEG header");
  for (const part of parts) {
    if (isExif(part)) {
      const base = part.end - part.payload.length;
      add(part.start, base - part.start, "APP1 header");
      add(base, 6, "Exif header");
      inspectExif(part.payload.subarray(6), resources, () => {}, base + 6, undefined, add);
    } else if (part.marker === 218) {
      // Entropy-coded data may contain stuffed ff bytes and restart markers.
      let end = part.end;
      resources.admit("work", bytes.length - end);
      while (end + 1 < bytes.length && !(bytes[end] === 255 && bytes[end + 1] === 217)) end++;
      add(part.start, end - part.start, "[JPEG Image Data]");
      add(end, 2, "JPEG EOI");
    } else {
      const label = part.marker === 224 && part.payload[0] === 74 && part.payload[1] === 70 && part.payload[2] === 73 && part.payload[3] === 70 ? "APP0 JFIF segment"
        : part.marker === 254 ? "COM Comment segment" : part.marker === 217 ? "JPEG EOI"
        : part.marker === 219 ? "[JPEG DQT]" : part.marker === 196 ? "[JPEG DHT]"
        : part.marker >= 192 && part.marker <= 207 ? "[JPEG SOF" + (part.marker - 192) + "]"
        : part.marker >= 224 && part.marker <= 239 ? "APP" + (part.marker - 224) + " segment"
        : "[JPEG 0x" + part.marker.toString(16) + "]";
      add(part.start, part.end - part.start, label);
    }
  }
  resources.admit("work", blocks.length * Math.ceil(Math.log2(blocks.length + 1)));
  resources.admit("retained", blocks.length * 16);
  blocks.sort((a, b) => a.start - b.start);
  // Directory entries get their own 12-byte row; all other rows use the
  // selected origin's 16-byte boundaries, including negative addresses.
  resources.admit("retained", blocks.length * 16);
  const entries = blocks.filter(block => block.entry);
  for (let index = 1; index < entries.length; index++) {
    resources.admit("work", 1);
    if (entries[index]!.start < entries[index - 1]!.end) throw new Error("Overlapping EXIF dump entries");
  }
  let entryIndex = 0, blockIndex = 0, covered = 0, pendingLabel = "";
  const addresses: string[] = [], hex: string[] = [], ascii: string[] = [], labels: string[] = [];
  for (let start = 0; start < bytes.length;) {
    resources.admit("work", 256);
    resources.admit("retained", 4096);
    const relative = start - origin;
    const column = ((relative % 16) + 16) % 16;
    const entry = entries[entryIndex];
    const isEntry = entry?.start === start;
    let end = Math.min(bytes.length, isEntry ? entry.end : start + 16 - column);
    if (entry && !isEntry) end = Math.min(end, entry.start);
    if (isEntry) entryIndex++;
    addresses.push((relative < 0 ? "-" : " ") + Math.abs(relative).toString(16).padStart(4, "0") + "\n");
    const indent = isEntry ? 0 : column;
    let hexLine = "   ".repeat(indent), asciiLine = " ".repeat(indent), labelLine = pendingLabel;
    pendingLabel = "";
    for (let position = start; position < end; position++) {
      const byte = bytes[position]!;
      hexLine += byte.toString(16).padStart(2, "0") + " ";
      asciiLine += byte >= 32 && byte <= 126 ? String.fromCharCode(byte) : ".";
      while (blockIndex < blocks.length && blocks[blockIndex]!.start === position) {
        const block = blocks[blockIndex++]!;
        const length = labelLine.length + pendingLabel.length + block.label.length + 32;
        resources.admit("work", length);
        resources.admit("retained", length * 4);
        if (position > covered) labelLine += (labelLine ? " " : "") + (position - covered === 1 ? "[pad byte]" : "[unused data]");
        if (position > start && block.end > end) pendingLabel += (pendingLabel ? " " : "") + block.label;
        else labelLine += (labelLine ? " " : "") + block.label;
        covered = Math.max(covered, block.end);
      }
    }
    hex.push(hexLine.trimEnd() + "\n");
    ascii.push(escapeValue(asciiLine, "html", resources) + "\n");
    labels.push(escapeValue(labelLine, "html", resources) + "\n");
    start = end;
  }
  resources.admit("work", file.length);
  resources.admit("retained", file.length * 2 + 4096);
  const title = escapeValue("HTML Dump (" + file + ")", "html", resources);
  const header = '<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 4.0 Transitional//EN"\n "http://www.w3.org/TR/1998/REC-html40-19980424/loose.dtd">\n<html>\n<head>\n<title>\n' + title
    + '</title>\n<meta http-equiv="Content-Type" content="text/html; charset=UTF-8">\n<style type="text/css">body{color:#000;background:#fff}table.dump{border-collapse:collapse}table.dump td{vertical-align:top;padding:.2em .6em;border:1px solid #ccc}pre{margin:0}</style>\n</head>\n<body>\n<table class="dump"><tr>';
  const columns = [addresses, hex, ascii, labels];
  const length = header.length + columns.reduce((sum, lines) => sum + lines.reduce((size, line) => size + line.length, 0), 0) + 256;
  resources.admit("work", length);
  resources.admit("decoded", length * 2);
  resources.admit("retained", length * 8);
  resources.admit("output", length);
  return header + columns.map(lines => "<td><pre>" + lines.join("") + "</pre></td>").join("") + "</tr></table>\n</body></html>\n";
}
