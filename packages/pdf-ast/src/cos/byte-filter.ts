import {readBytes} from "@poe-code/safe-fs/contracts";
import {RustByteDecoder, CodecFormat, CodecStatus} from "safe-bash-byte-codec-engine";
import {PdfError} from "../errors.js";
import type {PdfFilterDecodeParms} from "./filters.js";
import type {PdfInflateOptions} from "./flate-stream.js";
import type {PdfMemoryArena} from "../memory-budget.js";

const errors: Readonly<Partial<Record<CodecStatus, string>>> = {
  [CodecStatus.Invalid]: "Invalid LZW code in stream",
  [CodecStatus.InvalidHex]: "Invalid byte in ASCIIHexDecode stream",
  [CodecStatus.InvalidAscii85]: "Invalid ASCII85 character",
  [CodecStatus.MisplacedZero]: "Invalid 'z' inside ASCII85 group",
  [CodecStatus.SingleDigit]: "Invalid trailing ASCII85 group",
};

export function createPdfByteFilterDecoder(format: CodecFormat, earlyChange = 1) {
  return (bytes: Uint8Array, maximum = Infinity, memory?: PdfMemoryArena): Uint8Array => {
    if (maximum !== Infinity && (!Number.isSafeInteger(maximum) || maximum < 0)) throw new RangeError("Invalid maxDecodedBytes");
    const codec = new RustByteDecoder(format, earlyChange, false, memory?.budget), chunks: Uint8Array[] = [];
    let at = 0, total = 0;
    try {
      for (;;) {
        const capacity = Math.min(65536, maximum - total);
        memory?.retain(capacity + 64);
        const output = new Uint8Array(capacity);
        const step = codec.push(bytes.subarray(at), output, true);
        at += step.read; total += step.written;
        if (step.status === CodecStatus.Finalize) at = bytes.length;
        const error = errors[step.status];
        if (error) throw new PdfError("E_CAPABILITY", error);
        if (step.status === CodecStatus.Output && total === maximum) throw new PdfError("E_LIMIT", "PDF filter output exceeds maximum decoded byte budget");
        if (step.written) chunks.push(output.subarray(0, step.written));
        if (step.status === CodecStatus.End || (step.status === CodecStatus.Input && at === bytes.length)) break;
      }
    } finally {codec.close();}
    memory?.retain(total);
    const output = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {output.set(chunk, offset); offset += chunk.length;}
    return output;
  };
}

/** Stateful byte codecs with bounded dictionaries and owned output chunks. */
export async function* decodePdfByteFilter(input: AsyncIterable<Uint8Array>, name: "hex" | "ascii85" | "runlength" | "lzw", parms: PdfFilterDecodeParms | undefined, options: PdfInflateOptions = {}): AsyncGenerator<Uint8Array> {
  const chunkBytes = options.chunkBytes ?? 64 * 1024;
  const maximum = options.maxDecodedBytes ?? Infinity;
  if (!Number.isSafeInteger(chunkBytes) || chunkBytes <= 0) throw new RangeError("Invalid chunkBytes");
  if (maximum !== Infinity && (!Number.isSafeInteger(maximum) || maximum < 0)) throw new RangeError("Invalid maxDecodedBytes");
  options.signal?.throwIfAborted();
  const format = {hex: CodecFormat.Hex, ascii85: CodecFormat.Ascii85, runlength: CodecFormat.RunLength, lzw: CodecFormat.Lzw}[name];
  const codec = new RustByteDecoder(format, parms?.EarlyChange ?? 1, false, options.memoryBudget);
  let output: Uint8Array | undefined;
  let releaseOutput: (() => void) | undefined;
  let used = 0, total = 0, turns = 0, done = false, finalized = false;
  async function* consume(bytes: Uint8Array, final = false) {
    let at = 0;
    for (;;) {
      options.signal?.throwIfAborted();
      if (!output) {
        const size = Math.min(chunkBytes, maximum - total);
        releaseOutput = options.memoryBudget?.reserve(size);
        output = new Uint8Array(size);
      }
      const end = Math.min(at + 16384, bytes.length);
      const step = codec.push(bytes.subarray(at, end), output.subarray(used), final && end === bytes.length);
      at += step.read; used += step.written; total += step.written;
      if (used && used === output.length) {
        const ready = output, release = releaseOutput;
        output = undefined; releaseOutput = undefined; used = 0;
        try { yield ready; }
        finally { release?.(); }
      }
      const error = errors[step.status];
      if (error) throw new PdfError("E_CAPABILITY", error);
      if (step.status === CodecStatus.Output && total === maximum) throw new PdfError("E_LIMIT", "PDF filter decoded byte limit exceeded");
      if (step.status === CodecStatus.End || step.status === CodecStatus.Finalize) {
        done = true; finalized = step.status === CodecStatus.End; break;
      }
      if (++turns % 64 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
      if (step.status === CodecStatus.Input && at === bytes.length) break;
    }
  }
  try {
    for await (const chunk of readBytes(input, options.signal)) {
      yield* consume(chunk);
      if (done) break;
    }
    if (!finalized) yield* consume(new Uint8Array(), true);
    if (used) {
      options.signal?.throwIfAborted();
      const release = options.memoryBudget?.reserve(used);
      try { yield output!.slice(0, used); }
      finally { release?.(); }
    }
  } finally { output = undefined; releaseOutput?.(); codec.close(); }
}
