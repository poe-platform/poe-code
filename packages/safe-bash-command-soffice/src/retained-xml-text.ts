import type { PagedStorage } from "@poe-code/safe-fs/storage";
import { yieldTurn } from "safe-bash-contracts/yield";
import type { SofficeSnapshot } from "./retained-input.js";

/** Decode references once; explicit ODF whitespace survives edge trimming. */
export async function retainXmlText(storage: PagedStorage, source: AsyncIterable<Uint8Array>, signal: AbortSignal, trim: boolean | "odf" = true): Promise<SofficeSnapshot> {
  const position = storage.allocate(0), decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  let size = 0, first = -1, last = 0, offset = 0, entities = false;
  const inspect = (text: string) => {
    if (!trim) { entities ||= text.includes("&") || text.includes("\r"); return; }
    for (const character of text) {
      const point = character.codePointAt(0)!;
      const length = point < 128 ? 1 : point < 2048 ? 2 : point < 65536 ? 3 : 4;
      if (trim === "odf" ? point !== 32 && point !== 9 && point !== 10 && point !== 13 : character.trim()) { if (first < 0) first = offset; last = offset + length; }
      if (character === "&" || character === "\r") entities = true;
      offset += length;
    }
  };
  for await (const chunk of source) {
    signal.throwIfAborted();
    for (let at = 0; at < chunk.length; at += 16384) {
      const bytes = chunk.subarray(at, at + 16384);
      await storage.append(bytes); size += bytes.length;
      inspect(decoder.decode(bytes, { stream: true }));
    }
  }
  inspect(decoder.decode());
  let result = trim ? { position: position + (first < 0 ? size : first), size: first < 0 ? 0 : last - first } : { position, size };
  if (!entities || !result.size) return result;
  result = await decode(storage, result, signal);
  if (trim === true) {
    first = -1; last = 0; offset = 0;
    for (let at = 0; at < result.size; at += 16384) {
      signal.throwIfAborted();
      inspect(decoder.decode(await storage.read(result.position + at, Math.min(16384, result.size - at)), {stream: true}));
    }
    inspect(decoder.decode());
    result = {position: result.position + (first < 0 ? result.size : first), size: first < 0 ? 0 : last - first};
  }
  return result;
}

async function decode(storage: PagedStorage, source: SofficeSnapshot, signal: AbortSignal): Promise<SofficeSnapshot> {
  const position = storage.allocate(0), encoder = new TextEncoder();
  const named: Readonly<Record<string, string>> = {lt: "<", gt: ">", quot: '"', apos: "'", amp: "&"};
  const buffer = new Uint8Array(16384);
  let used = 0, size = 0, pageStart = -1, page = new Uint8Array();
  const byte = async (at: number): Promise<number> => {
    if (at >= source.size) return -1;
    if (at < pageStart || at >= pageStart + page.length) {
      signal.throwIfAborted(); pageStart = at;
      page = new Uint8Array(await storage.read(source.position + at, Math.min(16384, source.size - at)));
      await yieldTurn(signal);
    }
    return page[at - pageStart]!;
  };
  const write = async (bytes: Uint8Array) => {
    for (let offset = 0; offset < bytes.length;) {
      const length = Math.min(buffer.length - used, bytes.length - offset);
      buffer.set(bytes.subarray(offset, offset + length), used);
      offset += length; used += length; size += length;
      if (used === buffer.length) { await storage.append(buffer); used = 0; }
    }
  };
  for (let at = 0; at < source.size;) {
    const current = await byte(at);
    if (current === 13) {
      await write(Uint8Array.of(10));
      at += await byte(at + 1) === 10 ? 2 : 1;
      continue;
    }
    if (current !== 38) {
      const from = at - pageStart, amp = page.indexOf(38, from), cr = page.indexOf(13, from);
      const end = Math.min(amp < 0 ? page.length : amp, cr < 0 ? page.length : cr);
      await write(page.subarray(from, end)); at = pageStart + end;
      continue;
    }
    const start = at++;
    if (await byte(at) !== 35) {
      let name = "";
      while (name.length < 5 && await byte(at) >= 65 && await byte(at) <= 122) name += String.fromCharCode(await byte(at++));
      const replacement = named[name];
      if (replacement !== undefined && await byte(at) === 59) {
        await write(encoder.encode(replacement)); at++; continue;
      }
    } else {
      at++;
      const radix = await byte(at) === 120 ? 16 : 10;
      if (radix === 16) at++;
      let value = 0, digits = 0;
      for (;;) {
        const next = await byte(at);
        const digit = next >= 48 && next <= 57 ? next - 48 : radix === 16 && next >= 65 && next <= 70 ? next - 55 : radix === 16 && next >= 97 && next <= 102 ? next - 87 : -1;
        if (digit < 0) break;
        value = value * radix + digit; digits++; at++;
      }
      if (digits && await byte(at) === 59) {
        await write(encoder.encode(String.fromCodePoint(value))); at++; continue;
      }
    }
    // Preserve unsupported spellings for the owning XML admission layer.
    for (let index = start; index < at;) {
      await byte(index);
      const length = Math.min(at - index, pageStart + page.length - index);
      await write(page.subarray(index - pageStart, index - pageStart + length)); index += length;
    }
  }
  if (used) await storage.append(buffer.subarray(0, used));
  return { position, size };
}
