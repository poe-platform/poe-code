import { PagedStorage } from "@poe-code/safe-fs/storage";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import type { RangeSource } from "@poe-code/spreadsheet-engine/contracts";
import { readCfbRanges } from "@poe-code/spreadsheet-format-xls/cfb-range";
import { yieldTurn } from "safe-bash-contracts/yield";
import {Word97Formatting} from "./word97-formatting.js";
import {retainOfficeXml} from "./retained-docx.js";
import {docxDocumentPrefix, docxDocumentSuffix} from "./docx-parts.js";
import {escapeHtmlText} from "./html-escape.js";
import type { RetainedSofficeContext, SofficeSnapshot } from "./retained-input.js";

/** Word97–2003 body import: FIB -> selected table -> CLX -> character pieces. */
export async function retainWord97Text(storage: PagedStorage, source: SofficeSnapshot,
  context: RetainedSofficeContext, formatted = false): Promise<SofficeSnapshot> {
  const {signal} = context;
  function invalid(): never {throw new Error("Unsupported binary Word input: invalid or unsupported Word97 body text");}
  async function exact(stream: RangeSource, offset: number, length: number) {
    signal.throwIfAborted();
    if (offset < 0 || length < 0 || length > 4096 || offset > stream.size - length) invalid();
    const bytes = new Uint8Array(length);
    for (let used = 0; used < length;) {
      const part = await stream.read(offset + used, length - used, {signal});
      signal.throwIfAborted();
      if (!part.length || part.length > length - used) invalid();
      bytes.set(part, used); used += part.length;
    }
    return new DataView(bytes.buffer);
  }
  if ((await storage.read(source.position, 1))[0] !== 0xd0) invalid();
  // CFB indexes use separate caller-backed storage; text stays in the operation's store.
  const cfb = await readCfbRanges({size: source.size, async read(offset, length) {
    return new Uint8Array(await storage.read(source.position + offset, Math.min(16384, length, source.size - offset)));
  }}, {signal, limits: {...defaultSsconvertLimits, inputBytes: source.size * 2},
    environment: {env: {}, locale: "C", timezone: "UTC"}, own() {},
    createWorkingStorage: () => new PagedStorage(context)});
  try {
    const word = cfb.streams.get("WordDocument");
    if (!word) invalid();
    const fib = await exact(word, 0, 154);
    if (fib.getUint16(0, true) !== 0xa5ec || ![0xc1, 0xd9, 0x101, 0x10c, 0x112].includes(fib.getUint16(2, true)) ||
      fib.getUint16(10, true) & 0x8100 || fib.getUint16(32, true) !== 14 || fib.getUint16(62, true) !== 22) invalid();
    const pairs = fib.getUint16(152, true), bodyLength = fib.getUint32(76, true);
    if (pairs < 34 || 154 + pairs * 8 > word.size || bodyLength < 1 || bodyLength > source.size) invalid();
    const table = cfb.streams.get(fib.getUint16(10, true) & 0x200 ? "1Table" : "0Table");
    if (!table) invalid();
    const clx = await exact(word, 418, 8), start = clx.getUint32(0, true), length = clx.getUint32(4, true);
    if (length < 5 || start > table.size - length) invalid();
    let at = start;
    // CLX may prefix its piece table with length-delimited property modifiers.
    while (at < start + length && (await exact(table, at, 1)).getUint8(0) === 1) {
      if (at > start + length - 3) invalid();
      at += 3 + (await exact(table, at + 1, 2)).getUint16(0, true);
      await yieldTurn(signal);
    }
    if (at > start + length - 5) invalid();
    const header = await exact(table, at, 5), pieceBytes = header.getUint32(1, true);
    if (header.getUint8(0) !== 2 || pieceBytes < 16 || (pieceBytes - 4) % 12 || at + 5 + pieceBytes !== start + length) invalid();
    const count = (pieceBytes - 4) / 12, positions = at + 5, descriptors = positions + (count + 1) * 4;
    if ((await exact(table, positions, 4)).getUint32(0, true) !== 0) invalid();
    const position = storage.allocate(formatted ? 0 : bodyLength * 3 + 3), encoder = new TextEncoder();
    if (!formatted) await storage.write(position, Uint8Array.of(0xef, 0xbb, 0xbf));
    const formatting = formatted ? new Word97Formatting(word, table, exact, signal) : undefined;
    await formatting?.initialize();
    const xml = {position: storage.allocate(0), size: 0};
    async function append(value: string) {
      const bytes = encoder.encode(value);
      await storage.append(bytes); xml.size += bytes.length;
    }
    if (formatting) await append(docxDocumentPrefix);
    let paragraph: Awaited<ReturnType<Word97Formatting["paragraph"]>> | undefined;
    let size = 3, last = "", cp = 0;
    let unicode: TextDecoder | undefined;
    async function emit(text: string, offset = 0, width = 1) {
      for (const char of text) if (char.charCodeAt(0) < 32 && char !== "\r" && char !== "\t" && char !== "\v") invalid();
      if (formatting) {
        for (let used = 0; used < text.length;) {
          await yieldTurn(signal);
          if (!paragraph) {
            paragraph = await formatting.paragraph(offset + used * width);
            await append(`<w:p><w:pPr>${paragraph.xml}</w:pPr>`);
          }
          const run = await formatting.character(offset + used * width, paragraph.character);
          const end = Math.min(text.length, used + (run.end - offset - used * width) / width);
          if (!Number.isInteger(end) || end <= used) invalid();
          const newline = text.indexOf("\r", used), stop = newline < 0 ? end : Math.min(end, newline);
          if (stop > used) {
            const content = escapeHtmlText(text.slice(used, stop)).replaceAll("\t", '</w:t><w:tab/><w:t xml:space="preserve">').replaceAll("\v", '</w:t><w:br/><w:t xml:space="preserve">');
            await append(`<w:r><w:rPr>${run.xml}</w:rPr><w:t xml:space="preserve">${content}</w:t></w:r>`);
          }
          used = stop;
          if (used === newline) {await append("</w:p>"); paragraph = undefined; used++;}
        }
      }
      if (!formatting) {
        const paragraphs = text.split("\r");
        for (let index = 0; index < paragraphs.length; index++) {
          const bytes = encoder.encode(paragraphs[index]!.split("\v").join("\n"));
          await storage.write(position + size, bytes); size += bytes.length;
          if (index < paragraphs.length - 1) {
            await storage.write(position + size++, Uint8Array.of(10));
          }
        }
      }
      if (text) last = text.at(-1)!;
    }
    for (let index = 0; index < count; index++) {
      await yieldTurn(signal);
      const end = (await exact(table, positions + (index + 1) * 4, 4)).getUint32(0, true);
      const descriptor = await exact(table, descriptors + index * 8, 8), fc = descriptor.getUint32(2, true);
      if (formatting && descriptor.getUint16(6, true)) invalid(); // Piece-level formatting requires applying its PRM before FKP properties.
      const compressed = Boolean(fc & 0x40000000), offset = (fc & 0x3fffffff) / (compressed ? 2 : 1), width = compressed ? 1 : 2;
      if (end <= cp || end > 0x7fffffff || fc & 0x80000000 || !Number.isInteger(offset) ||
        offset < fib.getUint32(24, true) || offset > word.size - (end - cp) * width) invalid();
      const characters = Math.max(0, Math.min(end, bodyLength) - cp);
      if (characters) {
        if (compressed && unicode) {await emit(unicode.decode()); unicode = undefined;}
        const decoder = compressed ? new TextDecoder("windows-1252") : unicode ??= new TextDecoder("utf-16le", {fatal: true, ignoreBOM: true});
        let decodedOffset = offset;
        for (let used = 0; used < characters * width; used += 4096) {
          await yieldTurn(signal);
          const bytes = await exact(word, offset + used, Math.min(4096, characters * width - used));
          const text = decoder.decode(bytes, {stream: !compressed});
          await emit(text, decodedOffset, width); decodedOffset += text.length * width;
        }
      }
      cp = end;
    }
    if (unicode) await emit(unicode.decode());
    if (cp < bodyLength || last !== "\r") invalid();
    if (formatting) {
      await append(docxDocumentSuffix);
      const archive = await retainOfficeXml(storage, (async function* () {
        for (let at = 0; at < xml.size; at += 4096) {
          signal.throwIfAborted();
          yield new Uint8Array(await storage.read(xml.position + at, Math.min(4096, xml.size - at)));
        }
      })(), signal);
      const position = storage.allocate(archive.size); let written = 0;
      for await (const bytes of archive.read()) {await storage.write(position + written, bytes); written += bytes.length;}
      return {position, size: archive.size};
    }
    return {position, size};
  } finally {await cfb.close();}
}
