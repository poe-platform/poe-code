import {byteCodecRuntime, type Exports} from "./runtime.js";
export {RustInflater} from "./inflate.js";
export {RustDeflater} from "./deflate.js";
export {pngPasses, filterPngRow, unfilterPngRow, RustPngRowDecoder, writePngPixels} from "./png.js";
export {unfilterTiffRows} from "./tiff-predictor.js";
export {RustQoiDecoder, RustQoiEncoder} from "./qoi.js";

const cleanup = /* @__PURE__ */ new FinalizationRegistry<number>(pointer => byteCodecRuntime().lzw_destroy(pointer));
const decodeCleanup = /* @__PURE__ */ new FinalizationRegistry<{pointer: number; release: (() => void) | undefined; allocations: {bytes: number; release: (() => void) | undefined}[]}>(state => {
  byteCodecRuntime().codec_decode_destroy(state.pointer);
  state.release?.();
  for (const allocation of state.allocations) allocation.release?.();
});

export enum CodecStatus { Input, Output, End, Invalid, InvalidHex, InvalidAscii85, MisplacedZero, SingleDigit, Finalize, TruncatedLiteral, TruncatedRepeat, Yield }
export enum CodecFormat { Lzw, Hex, Ascii85, RunLength, Gif, PackBits, Base64, Base64Url, Base32, Base32Hex, Base16, Base2Msbf, Base2Lsbf, Z85, Base64Permissive, Base58 }

/** Encode PackBits packets as owned chunks; repeatPairs preserves PDF RunLength choices. */
export function* encodePackBits(input: Uint8Array, repeatPairs = false): Generator<Uint8Array> {
  if (!ArrayBuffer.isView(input) || Object.prototype.toString.call(input) !== "[object Uint8Array]") throw new TypeError("Expected Uint8Array");
  if (!input.length) return;
  const wasm = byteCodecRuntime();
  for (let offset = 0; offset < input.length;) {
    const bytes = input.subarray(offset, offset + 65536);
    new Uint8Array(wasm.memory.buffer, wasm.lzw_input(), bytes.length).set(bytes);
    offset += wasm.packbits_encode(bytes.length, offset + bytes.length === input.length, repeatPairs);
    const length = wasm.packbits_written();
    yield new Uint8Array(new Uint8Array(wasm.memory.buffer, wasm.codec_decode_output(), length));
  }
}

/** Bounded codecs into caller-owned buffers. For base encoding, parameter sets line wrapping. */
export class RustByteCodec {
  #wasm: Exports;
  #pointer: number;
  readonly #release: (() => void) | undefined;
  readonly #memoryBudget: {reserve(bytes: number): () => void} | undefined;
  readonly #allocations: {bytes: number; release: (() => void) | undefined}[] = [];
  readonly #dynamic: boolean;

  constructor(format = CodecFormat.Lzw, parameter: number | boolean = format === CodecFormat.Gif ? 8 : format >= CodecFormat.Base64 ? false : 1, encode = false, memoryBudget?: {reserve(bytes: number): () => void}) {
    if (!Number.isInteger(format) || format < 0 || format > CodecFormat.Base58) throw new RangeError("Invalid byte codec");
    if (format === CodecFormat.Gif && (typeof parameter !== "number" || !Number.isInteger(parameter) || parameter < 0 || parameter > 8)) throw new RangeError("Invalid GIF LZW dictionary");
    if (encode && (format < CodecFormat.Base64 || format === CodecFormat.Base64Permissive || typeof parameter !== "number" || !Number.isInteger(parameter) || parameter < 0)) throw new RangeError("Invalid base encoding parameters");
    this.#wasm = byteCodecRuntime();
    this.#memoryBudget = memoryBudget;
    this.#dynamic = format === CodecFormat.Base58;
    this.#release = memoryBudget?.reserve(this.#wasm.codec_decode_memory_bytes(format, encode));
    try { this.#pointer = this.#wasm.codec_decode_create(format, parameter, encode); }
    catch (error) { this.#release?.(); throw error; }
    decodeCleanup.register(this, {pointer: this.#pointer, release: this.#release, allocations: this.#allocations}, this);
  }

  push(input: Uint8Array, output: Uint8Array, final = false): {read: number; written: number; status: CodecStatus} {
    if (!this.#pointer) throw new Error("Byte decoder is closed");
    for (const bytes of [input, output]) {
      if (!ArrayBuffer.isView(bytes) || Object.prototype.toString.call(bytes) !== "[object Uint8Array]") throw new TypeError("Expected Uint8Array");
    }
    try {
      const bytes = input.subarray(0, 65536);
      new Uint8Array(this.#wasm.memory.buffer, this.#wasm.lzw_input(), bytes.length).set(bytes);
      const status = this.#wasm.codec_decode_push(this.#pointer, bytes.length, Math.min(output.length, 65536), final && bytes.length === input.length);
      const read = this.#wasm.codec_decode_read(this.#pointer), written = this.#wasm.codec_decode_written(this.#pointer);
      if (this.#dynamic) {
        const live = this.#wasm.codec_decode_live_bytes(this.#pointer);
        // There are at most two allocations: current digits and their replacement.
        while (this.#allocations.length && (live === 0 || this.#allocations.length === 2 && live === this.#allocations[1]!.bytes)) {
          this.#allocations.shift()!.release?.();
        }
        const growth = this.#wasm.codec_decode_growth(this.#pointer);
        if (growth) {
          const release = this.#memoryBudget?.reserve(growth);
          this.#allocations.push({bytes: growth, release});
          if (!this.#wasm.codec_decode_grow(this.#pointer)) throw new Error("Byte codec allocation failed");
        }
      }
      output.set(new Uint8Array(this.#wasm.memory.buffer, this.#wasm.codec_decode_output(), written));
      return {read, written, status};
    } catch (error) {
      this.close();
      throw error;
    }
  }

  close(): void {
    if (this.#pointer) {
      decodeCleanup.unregister(this);
      this.#wasm.codec_decode_destroy(this.#pointer);
      this.#pointer = 0;
      this.#release?.();
      for (const allocation of this.#allocations.splice(0)) allocation.release?.();
    }
  }
}

export {RustByteCodec as RustByteDecoder};

/** Decode a PEM envelope with matching, complete BEGIN/END boundaries. */
export function decodePem(input: Uint8Array): Uint8Array<ArrayBuffer> {
  if (!ArrayBuffer.isView(input) || Object.prototype.toString.call(input) !== "[object Uint8Array]") throw new TypeError("Expected Uint8Array");
  const wasm = byteCodecRuntime();
  const pointer = wasm.ssh_key_create(input.length);
  try {
    new Uint8Array(wasm.memory.buffer, wasm.ssh_key_data(pointer), input.length).set(input);
    const status = wasm.pem_decode(pointer);
    const output = new Uint8Array(wasm.memory.buffer, wasm.ssh_key_data(pointer), wasm.ssh_key_length(pointer));
    if (status < 0) throw new Error(new TextDecoder().decode(output));
    return output.slice();
  } finally { wasm.ssh_key_destroy(pointer); }
}

/** Permissive Base64 decoding for existing key, signature and byte readers. */
export function decodeBase64(input: string | Uint8Array): Uint8Array {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  if (!ArrayBuffer.isView(bytes) || Object.prototype.toString.call(bytes) !== "[object Uint8Array]") throw new TypeError("Expected string or Uint8Array");
  const output = new Uint8Array(Math.floor(bytes.length * 3 / 4));
  const decoder = new RustByteCodec(CodecFormat.Base64Permissive);
  let offset = 0, written = 0;
  try {
    for (;;) {
      const step = decoder.push(bytes.subarray(offset), output.subarray(written), true);
      offset += step.read;
      written += step.written;
      if (step.status === CodecStatus.End) return output.subarray(0, written);
    }
  } finally { decoder.close(); }
}

/** Standard padded Base64 text; wrapping never adds a trailing newline. */
export function encodeBase64(input: Uint8Array, wrap = 0): string {
  const encoder = new RustByteCodec(CodecFormat.Base64, wrap, true);
  try {
    const output = new Uint8Array(65536);
    const text = new TextDecoder();
    let offset = 0, result = "";
    for (;;) {
      const step = encoder.push(input.subarray(offset), output, true);
      offset += step.read;
      result += text.decode(output.subarray(0, step.written));
      if (step.status === CodecStatus.End) return result.endsWith("\n") ? result.slice(0, -1) : result;
    }
  } finally { encoder.close(); }
}

/** Padded Base64 in bounded text chunks, preserving input backpressure. */
export async function* encodeBase64Chunks(input: AsyncIterable<Uint8Array>, signal: AbortSignal): AsyncGenerator<string> {
  signal.throwIfAborted();
  const codec = new RustByteCodec(CodecFormat.Base64, 0, true);
  try {
    const output = new Uint8Array(4096), decoder = new TextDecoder();
    function* encode(bytes: Uint8Array, final = false) {
      let offset = 0;
      for (;;) {
        signal.throwIfAborted();
        const step = codec.push(bytes.subarray(offset), output, final);
        offset += step.read;
        if (step.written) yield decoder.decode(output.subarray(0, step.written));
        signal.throwIfAborted();
        if (step.status === CodecStatus.End || step.status === CodecStatus.Input && offset === bytes.length) return;
      }
    }
    for await (const bytes of input) yield* encode(bytes);
    yield* encode(new Uint8Array(), true);
  } finally { codec.close(); }
}

/** Streaming TIFF/PDF early-change LZW. Close when abandoning an input stream. */
export class RustLzwEncoder {
  #wasm: Exports;
  #pointer: number;
  #chunkSize: number;
  #active = false;

  constructor(chunkSize = 65536) {
    if (!Number.isSafeInteger(chunkSize) || chunkSize <= 0) throw new RangeError("Invalid LZW chunk size");
    this.#chunkSize = Math.min(chunkSize, 65536);
    this.#wasm = byteCodecRuntime();
    this.#pointer = this.#wasm.lzw_create();
    cleanup.register(this, this.#pointer, this);
  }

  *push(bytes: Uint8Array, final = false): Generator<Uint8Array> {
    if (!this.#pointer) throw new Error("LZW encoder is closed");
    if (this.#active) throw new Error("LZW push is already active");
    if (!ArrayBuffer.isView(bytes) || Object.prototype.toString.call(bytes) !== "[object Uint8Array]") throw new TypeError("Expected Uint8Array");
    this.#active = true;
    let drained = false;
    try {
      for (let offset = 0;; offset += 65536) {
        if (!this.#pointer) throw new Error("LZW encoder is closed");
        const input = bytes.subarray(offset, offset + 65536);
        new Uint8Array(this.#wasm.memory.buffer, this.#wasm.lzw_input(), input.length).set(input);
        const last = offset + input.length === bytes.length;
        const length = this.#wasm.lzw_push(this.#pointer, input.length, final && last);
        for (let at = 0; at < length; at += this.#chunkSize) {
          if (!this.#pointer) throw new Error("LZW encoder is closed");
          const count = Math.min(this.#chunkSize, length - at);
          yield new Uint8Array(new Uint8Array(this.#wasm.memory.buffer, this.#wasm.lzw_output(this.#pointer) + at, count));
        }
        if (last) break;
      }
      drained = true;
    } finally {
      this.#active = false;
      if (final || !drained) this.close();
    }
  }

  close(): void {
    if (this.#pointer) {
      cleanup.unregister(this);
      this.#wasm.lzw_destroy(this.#pointer);
      this.#pointer = 0;
    }
  }
}
