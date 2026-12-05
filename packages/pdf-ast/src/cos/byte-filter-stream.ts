import { readBytes } from "@poe-code/safe-fs/contracts";
import {RustLzwDecoder, LzwStatus} from "safe-bash-lzw-engine";
import { PdfError } from "../errors.js";
import type { PdfFilterDecodeParms } from "./filters.js";
import type { PdfInflateOptions } from "./flate-stream.js";

type ByteCodes = { readonly done: boolean; push(bytes: Uint8Array, final?: boolean): Generator<number> };

function textCodes(name: "hex" | "ascii85" | "runlength"): ByteCodes {
  let done = false;
  let nibble = -1;
  let group = 0, digits = 0;
  let remaining = 0, repeat = false;
  return {
    get done() { return done; },
    *push(bytes, final = false) {
      for (const byte of bytes) {
        if (done) break;
        if (name === "runlength") {
          if (remaining > 0) {
            if (repeat) { while (remaining-- > 0) yield byte; repeat = false; remaining = 0; }
            else { yield byte; remaining--; }
          } else if (byte === 128) done = true;
          else { remaining = byte < 128 ? byte + 1 : 257 - byte; repeat = byte > 128; }
          continue;
        }
        if (byte === (name === "hex" ? 62 : 126)) { done = true; break; }
        if (byte === 0 || byte === 9 || byte === 10 || byte === 12 || byte === 13 || byte === 32) continue;
        if (name === "hex") {
          const value = byte >= 48 && byte <= 57 ? byte - 48 : byte >= 65 && byte <= 70 ? byte - 55 : byte >= 97 && byte <= 102 ? byte - 87 : -1;
          if (value < 0) throw new PdfError("E_CAPABILITY", "Invalid byte in ASCIIHexDecode stream");
          if (nibble < 0) nibble = value;
          else { yield (nibble << 4) | value; nibble = -1; }
        } else {
          if (byte === 122) {
            if (digits !== 0) throw new PdfError("E_CAPABILITY", "Invalid 'z' inside ASCII85 group");
            yield 0; yield 0; yield 0; yield 0;
          } else {
            if (byte < 33 || byte > 117) throw new PdfError("E_CAPABILITY", "Invalid ASCII85 character");
            group = group * 85 + byte - 33; digits++;
            if (digits === 5) {
              for (let shift = 24; shift >= 0; shift -= 8) yield (group >>> shift) & 255;
              group = 0; digits = 0;
            }
          }
        }
      }
      if (final) {
        if (name === "hex" && nibble >= 0) { yield nibble << 4; nibble = -1; }
        if (name === "ascii85") {
          if (digits === 1) throw new PdfError("E_CAPABILITY", "Invalid trailing ASCII85 group");
          if (digits > 1) {
            const count = digits - 1;
            while (digits++ < 5) group = group * 85 + 84;
            for (let i = 0; i < count; i++) yield (group >>> (24 - i * 8)) & 255;
            group = 0; digits = 0;
          }
        }
        if (name === "runlength" && repeat) { while (remaining-- > 0) yield 0; remaining = 0; repeat = false; }
        done = true;
      }
    },
  };
}

/** Stateful byte codecs with bounded dictionaries and owned output chunks. */
export async function* decodePdfByteFilter(input: AsyncIterable<Uint8Array>, name: "hex" | "ascii85" | "runlength" | "lzw", parms: PdfFilterDecodeParms | undefined, options: PdfInflateOptions = {}): AsyncGenerator<Uint8Array> {
  const chunkBytes = options.chunkBytes ?? 64 * 1024;
  const maximum = options.maxDecodedBytes ?? Infinity;
  if (!Number.isSafeInteger(chunkBytes) || chunkBytes <= 0) throw new RangeError("Invalid chunkBytes");
  if (maximum !== Infinity && (!Number.isSafeInteger(maximum) || maximum < 0)) throw new RangeError("Invalid maxDecodedBytes");
  options.signal?.throwIfAborted();
  if (name === "lzw") {
    const codec = new RustLzwDecoder(parms?.EarlyChange ?? 1);
    let output: Uint8Array | undefined;
    let used = 0, total = 0, turns = 0, done = false;
    try {
      for await (const chunk of readBytes(input, options.signal)) {
        let at = 0;
        for (;;) {
          options.signal?.throwIfAborted();
          output ??= new Uint8Array(Math.min(chunkBytes, maximum - total));
          const step = codec.push(chunk.subarray(at, at + 16384), output.subarray(used));
          at += step.read; used += step.written; total += step.written;
          if (used && used === output.length) { const ready = output; output = undefined; used = 0; yield ready; }
          if (step.status === LzwStatus.Invalid) throw new PdfError("E_CAPABILITY", "Invalid LZW code in stream");
          if (step.status === LzwStatus.Output && total === maximum) throw new PdfError("E_LIMIT", "PDF filter decoded byte limit exceeded");
          if (step.status === LzwStatus.End) { done = true; break; }
          if (++turns % 64 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
          if (step.status === LzwStatus.Input && at === chunk.length) break;
        }
        if (done) break;
      }
      if (used) { options.signal?.throwIfAborted(); yield output!.slice(0, used); }
    } finally { codec.close(); }
    return;
  }
  const codec = textCodes(name);
  let output: Uint8Array | undefined;
  let used = 0, total = 0, turns = 0;
  function* consume(bytes: Uint8Array, final = false) {
    for (const byte of codec.push(bytes, final)) {
      if (total >= Math.min(maximum, Number.MAX_SAFE_INTEGER)) throw new PdfError("E_LIMIT", "PDF filter decoded byte limit exceeded");
      output ??= new Uint8Array(Math.min(chunkBytes, maximum - total));
      output[used++] = byte; total++;
      if (used === output.length) { const ready = output; output = undefined; used = 0; yield ready; }
    }
  }
  for await (const chunk of readBytes(input, options.signal)) {
    for (const decoded of consume(chunk)) {
      options.signal?.throwIfAborted(); yield decoded;
      if (++turns % 64 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
    }
    if (codec.done) break;
    if (++turns % 64 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
  }
  for (const decoded of consume(new Uint8Array(0), true)) { options.signal?.throwIfAborted(); yield decoded; }
  if (used) { options.signal?.throwIfAborted(); yield output!.slice(0, used); }
}
