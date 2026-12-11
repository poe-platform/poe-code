import { PagedStorage } from "@poe-code/safe-fs/storage";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import type { RangeSource } from "@poe-code/spreadsheet-engine/contracts";
import { readCfbRanges } from "@poe-code/spreadsheet-format-xls/cfb-range";
import { yieldTurn } from "safe-bash-contracts/yield";
import type { RetainedOfficeBlocks } from "./retained-office-blocks.js";
import type { RetainedSofficeContext, SofficeSnapshot } from "./retained-input.js";

/** Word97–2003 body text only: FIB -> selected table -> CLX -> character pieces. */
export async function retainWord97Text(storage: PagedStorage, source: SofficeSnapshot,
  context: RetainedSofficeContext, document?: RetainedOfficeBlocks): Promise<SofficeSnapshot> {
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
    const position = storage.allocate(bodyLength * 3 + 3), encoder = new TextEncoder();
    await storage.write(position, Uint8Array.of(0xef, 0xbb, 0xbf));
    let size = 3, paragraphStart = 3, last = "", cp = 0;
    let unicode: TextDecoder | undefined;
    async function emit(text: string) {
      for (const char of text) if (char.charCodeAt(0) < 32 && char !== "\r" && char !== "\t" && char !== "\v") invalid();
      const paragraphs = text.split("\r");
      for (let index = 0; index < paragraphs.length; index++) {
        const bytes = encoder.encode(paragraphs[index]!.split("\v").join("\n"));
        await storage.write(position + size, bytes); size += bytes.length;
        if (index < paragraphs.length - 1) {
          await document?.paragraph({position: position + paragraphStart, size: size - paragraphStart}, false);
          await storage.write(position + size++, Uint8Array.of(10)); paragraphStart = size;
        }
      }
      if (text) last = text.at(-1)!;
    }
    for (let index = 0; index < count; index++) {
      await yieldTurn(signal);
      const end = (await exact(table, positions + (index + 1) * 4, 4)).getUint32(0, true);
      const descriptor = await exact(table, descriptors + index * 8, 8), fc = descriptor.getUint32(2, true);
      const compressed = Boolean(fc & 0x40000000), offset = (fc & 0x3fffffff) / (compressed ? 2 : 1), width = compressed ? 1 : 2;
      if (end <= cp || end > 0x7fffffff || fc & 0x80000000 || !Number.isInteger(offset) ||
        offset < fib.getUint32(24, true) || offset > word.size - (end - cp) * width) invalid();
      const characters = Math.max(0, Math.min(end, bodyLength) - cp);
      if (characters) {
        if (compressed && unicode) {await emit(unicode.decode()); unicode = undefined;}
        const decoder = compressed ? new TextDecoder("windows-1252") : unicode ??= new TextDecoder("utf-16le", {fatal: true, ignoreBOM: true});
        for (let used = 0; used < characters * width; used += 4096) {
          await yieldTurn(signal);
          const bytes = await exact(word, offset + used, Math.min(4096, characters * width - used));
          await emit(decoder.decode(bytes, {stream: !compressed}));
        }
      }
      cp = end;
    }
    if (unicode) await emit(unicode.decode());
    if (cp < bodyLength || last !== "\r") invalid();
    return {position, size};
  } finally {await cfb.close();}
}
