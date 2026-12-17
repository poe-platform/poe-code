import { decodeJpegToRgba } from "../extract/images.js";
import {RustLzwEncoder, CodecFormat, encodePackBits, unfilterPngRow, unfilterTiffRows} from "safe-bash-byte-codec-engine";
import {createPdfByteFilterDecoder} from "./byte-filter.js";
import { validateFlateDistances } from "./flate-stream.js";
import { decodeCcittFax } from "./ccitt.js";
export { decodeCcittFax } from "./ccitt.js";
import { createByteCodec, transformBytes, ByteCodecError } from "@poe-code/compression";
import { FlateStream, Stream } from "../vendor/pdfjs-fonts.mjs";
import { dictGet, type PdfCosDict, type PdfCosNode, type PdfCosStream } from "../ast.js";
import { PdfError } from "../errors.js";
import type { PdfMemoryArena } from "../memory-budget.js";

export interface PdfFilterDecodeParms {
  readonly ColorTransform?: number | undefined;
  readonly Predictor?: number | undefined;
  readonly Columns?: number | undefined;
  readonly Colors?: number | undefined;
  readonly BitsPerComponent?: number | undefined;
  readonly EarlyChange?: number | undefined;
  readonly K?: number | undefined;
  readonly Rows?: number | undefined;
  readonly BlackIs1?: boolean | undefined;
  readonly EndOfLine?: boolean | undefined;
  readonly EncodedByteAlign?: boolean | undefined;
}

const DEFAULT_MAX_DECODED_BYTES = Infinity;

export function encodeFlate(bytes: Uint8Array, memory?: PdfMemoryArena, compressionLevel?: number): Uint8Array {
  // Retain the encoder and result admissions until the document owner closes.
  const memoryBudget = memory ? { reserve(bytes: number) { memory.retain(bytes); return () => {}; } } : undefined;
  memory?.retain(512 * 1024); // Deflate hash/window scratch.
  return transformBytes(bytes, { direction: "encode", format: "zlib", ...(compressionLevel === undefined ? {} : { level: compressionLevel }), ...(memoryBudget ? { memoryBudget } : {}) });
}

// Keep PDF.js recovery while checking the budget before any output-buffer growth.
class BoundedFlateStream extends FlateStream {
  constructor(bytes: Uint8Array, private readonly maxDecodedBytes: number, private readonly memory?: PdfMemoryArena) {
    super(new Stream(bytes));
  }

  override ensureBuffer(requested: number): Uint8Array {
    if (requested > this.maxDecodedBytes) {
      throw new PdfError("E_LIMIT", "FlateDecode output exceeds maximum decoded byte budget");
    }
    if (requested <= this.buffer.byteLength) return this.buffer;
    let size = this.minBufferLength;
    while (size < requested) size *= 2;
    const prev = this.buffer;
    this.memory?.retain(Math.min(size, this.maxDecodedBytes));
    const buffer = new Uint8Array(Math.min(size, this.maxDecodedBytes));
    buffer.set(prev);
    // PDF.js shares the initial empty buffer across all decoder instances.
    if (prev.byteLength > 0 && prev.byteOffset === 0 && typeof (prev.buffer as unknown as { transfer?: (n: number) => ArrayBuffer }).transfer === "function") {
      try { (prev.buffer as unknown as { transfer: (n: number) => ArrayBuffer }).transfer(0); } catch { /* Detachment is best effort for host buffers. */ }
    }
    return (this.buffer = buffer);
  }
}

export function decodeFlate(
  bytes: Uint8Array,
  parms?: PdfFilterDecodeParms,
  maxDecodedBytes = DEFAULT_MAX_DECODED_BYTES,
  rejectInvalidDistances = false,
  memory?: PdfMemoryArena
): Uint8Array {
  // Native qpdf emits empty FlateDecode streams without a zlib envelope.
  if (bytes.length === 0) return applyPredictor(bytes, parms, memory);
  memory?.retain(65536); // Huffman tables and the synchronous decoder's working state.
  if (rejectInvalidDistances) validateFlateDistances(bytes, maxDecodedBytes);
  let inflated: Uint8Array;
  try {
    inflated = new BoundedFlateStream(bytes, maxDecodedBytes, memory).getBytes();
  } catch (error) {
    if (error instanceof PdfError && error.code === "E_LIMIT") throw error;
    // Like pypdf, retain useful output when a wrapped stream ends prematurely.
    // Keep raw-DEFLATE compatibility and reject malformed data/header errors.
    const wrapped = (bytes[0] === 0x1f && bytes[1] === 0x8b) ||
      (bytes.length >= 2 && (bytes[0]! & 15) === 8 && (bytes[0]! >>> 4) <= 7 &&
        ((bytes[0]! << 8) | bytes[1]!) % 31 === 0);
    const decoder = createByteCodec({
      ...(memory?.budget ? { memoryBudget: memory.budget } : {}),
      direction: "decode",
      format: wrapped ? "zlib-or-gzip" : "raw",
      chunkSize: Math.max(1, Math.min(64 * 1024, maxDecodedBytes + 1)),
    });
    const chunks: Uint8Array[] = [];
    let length = 0;
    try {
      for (const chunk of decoder.push(bytes, true)) {
        memory?.retain(chunk.buffer.byteLength + 64);
        length += chunk.length;
        if (length > maxDecodedBytes) {
          throw new PdfError("E_LIMIT", "FlateDecode output exceeds maximum decoded byte budget");
        }
        chunks.push(chunk);
      }
    } catch (error) {
      if (error instanceof PdfError) throw error;
      if (!(wrapped && error instanceof ByteCodecError && error.code === "truncated" && length > 0)) {
        throw new PdfError("E_CAPABILITY", "Invalid FlateDecode compressed stream");
      }
    } finally { decoder.close(); }
    memory?.retain(length);
    inflated = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      inflated.set(chunk, offset);
      offset += chunk.length;
    }
  }
  return applyPredictor(inflated, parms, memory);
}

export function applyPredictor(bytes: Uint8Array, parms?: PdfFilterDecodeParms, memory?: PdfMemoryArena): Uint8Array {
  const predictor = parms?.Predictor ?? 1;
  if (predictor <= 1) return bytes;

  const colors = parms?.Colors ?? 1;
  const bits = parms?.BitsPerComponent ?? 8;
  const columns = parms?.Columns ?? 1;
  if (colors < 1 || ![1, 2, 4, 8, 16].includes(bits) || columns < 1) {
    throw new PdfError("E_CAPABILITY", "Invalid PDF stream predictor parameters");
  }

  const bytesPerPixel = Math.max(1, Math.ceil((colors * bits) / 8));
  const rowBytes = Math.ceil((columns * colors * bits) / 8);

  if (predictor === 2) {
    const rows = Math.floor(bytes.length / rowBytes);
    memory?.retain(rows * rowBytes);
    const out = new Uint8Array(bytes.subarray(0, rows * rowBytes));
    unfilterTiffRows(out, colors, bits, columns);
    return out;
  }

  if (predictor >= 10 && predictor <= 15) {
    const stride = rowBytes + 1;
    const rows = Math.floor(bytes.length / stride);
    memory?.retain(rows * rowBytes);
    const out = new Uint8Array(rows * rowBytes);
    for (let r = 0; r < rows; r++) {
      const srcBase = r * stride;
      const dstBase = r * rowBytes;
      const filter = bytes[srcBase]!;
      if (filter > 4) {
        throw new PdfError("E_CAPABILITY", `Invalid PNG row predictor type: ${filter}`);
      }
      const row = out.subarray(dstBase, dstBase + rowBytes);
      row.set(bytes.subarray(srcBase + 1, srcBase + 1 + rowBytes));
      unfilterPngRow(row, out.subarray(Math.max(0, dstBase - rowBytes), dstBase), bytesPerPixel, filter);
    }
    return out;
  }

  throw new PdfError("E_CAPABILITY", `Unsupported PDF predictor: ${predictor}`);
}

export function encodeAsciiHex(bytes: Uint8Array): Uint8Array {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, "0").toUpperCase();
  }
  out += ">";
  return new TextEncoder().encode(out);
}

export const decodeAsciiHex = createPdfByteFilterDecoder(CodecFormat.Hex);

export function encodeAscii85(bytes: Uint8Array): Uint8Array {
  const out: number[] = [];
  let i = 0;
  while (i + 4 <= bytes.length) {
    const val =
      ((bytes[i]! << 24) >>> 0) +
      ((bytes[i + 1]! << 16) >>> 0) +
      ((bytes[i + 2]! << 8) >>> 0) +
      (bytes[i + 3]! >>> 0);
    if (val === 0) {
      out.push(0x7a);
    } else {
      let rem = val;
      const digits = [0, 0, 0, 0, 0];
      for (let d = 4; d >= 0; d--) {
        digits[d] = (rem % 85) + 33;
        rem = Math.floor(rem / 85);
      }
      out.push(...digits);
    }
    i += 4;
  }
  const remCount = bytes.length - i;
  if (remCount > 0) {
    let val = 0;
    for (let j = 0; j < 4; j++) {
      val = val * 256 + (j < remCount ? bytes[i + j]! : 0);
    }
    const digits = [0, 0, 0, 0, 0];
    for (let d = 4; d >= 0; d--) {
      digits[d] = (val % 85) + 33;
      val = Math.floor(val / 85);
    }
    for (let j = 0; j < remCount + 1; j++) {
      out.push(digits[j]!);
    }
  }
  out.push(0x7e, 0x3e);
  return Uint8Array.from(out);
}

export const decodeAscii85 = createPdfByteFilterDecoder(CodecFormat.Ascii85);

export function encodeRunLength(bytes: Uint8Array): Uint8Array {
  const chunks = [...encodePackBits(bytes, true)];
  const output = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.length, 1));
  let offset = 0;
  for (const chunk of chunks) { output.set(chunk, offset); offset += chunk.length; }
  output[offset] = 128;
  return output;
}

export const decodeRunLength = createPdfByteFilterDecoder(CodecFormat.RunLength);

export function encodeLzw(bytes: Uint8Array): Uint8Array {
  const codec = new RustLzwEncoder();
  try {
    const chunks = [...codec.push(bytes, true)];
    const output = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.length, 0));
    let offset = 0;
    for (const chunk of chunks) { output.set(chunk, offset); offset += chunk.length; }
    return output;
  } finally { codec.close(); }
}

export function decodeLzw(bytes: Uint8Array, parms?: PdfFilterDecodeParms, maxDecodedBytes = DEFAULT_MAX_DECODED_BYTES, memory?: PdfMemoryArena): Uint8Array {
  const decode = createPdfByteFilterDecoder(CodecFormat.Lzw, parms?.EarlyChange ?? 1);
  return applyPredictor(decode(bytes, maxDecodedBytes, memory), parms, memory);
}

export function decodePdfFilter(
  filterName: string,
  bytes: Uint8Array,
  parms?: PdfFilterDecodeParms,
  maxDecodedBytes = DEFAULT_MAX_DECODED_BYTES,
  rejectInvalidDistances = false,
  memory?: PdfMemoryArena,
  decodeDct = false
): Uint8Array {
  switch (filterName) {
    case "FlateDecode":
    case "Fl":
      return decodeFlate(bytes, parms, maxDecodedBytes, rejectInvalidDistances, memory);
    case "LZWDecode":
    case "LZW":
      return decodeLzw(bytes, parms, maxDecodedBytes, memory);
    case "ASCIIHexDecode":
    case "AHx":
      return decodeAsciiHex(bytes, maxDecodedBytes, memory);
    case "ASCII85Decode":
    case "A85":
      return decodeAscii85(bytes, maxDecodedBytes, memory);
    case "RunLengthDecode":
    case "RL":
      return decodeRunLength(bytes, maxDecodedBytes, memory);
    case "CCITTFaxDecode":
    case "CCF":
      return decodeCcittFax(bytes, parms, memory);
    case "DCTDecode":
    case "DCT":
      return decodeDct ? decodeJpegToRgba(bytes, 1, 1, maxDecodedBytes, { preserveSamples: true, isSourcePdf: true, colorTransform: parms?.ColorTransform, ...(memory ? { onDecoderAllocation: memory.retain.bind(memory) } : {}) }).data : bytes;
    case "JPXDecode":
    case "JBIG2Decode":
    case "Identity":
    case "Crypt":
      return bytes;
    default:
      throw new PdfError("E_CAPABILITY", `Unsupported PDF filter: ${filterName}`);
  }
}

export function decodePdfFilterPipeline(
  filters: readonly string[],
  bytes: Uint8Array,
  parmsList?: readonly (PdfFilterDecodeParms | undefined)[],
  maxDecodedBytes = DEFAULT_MAX_DECODED_BYTES,
  rejectInvalidDistances = false,
  memory?: PdfMemoryArena,
  decodeDct = false
): Uint8Array {
  let current = bytes;
  for (let i = 0; i < filters.length; i++) {
    current = decodePdfFilter(filters[i]!, current, parmsList?.[i], maxDecodedBytes, rejectInvalidDistances, memory, decodeDct);
  }
  return current;
}

export function extractDecodeParms(
  dict: PdfCosDict,
  resolve: (node: PdfCosNode | undefined) => PdfCosNode | undefined = n => n
): PdfFilterDecodeParms {
  const colorTransform = resolve(dictGet(dict, "ColorTransform"));
  const p = resolve(dictGet(dict, "Predictor"));
  const c = resolve(dictGet(dict, "Colors"));
  const b = resolve(dictGet(dict, "BitsPerComponent") ?? dictGet(dict, "BPC"));
  const cols = resolve(dictGet(dict, "Columns"));
  const ec = resolve(dictGet(dict, "EarlyChange"));
  const kNode = resolve(dictGet(dict, "K"));
  const rowsNode = resolve(dictGet(dict, "Rows"));
  const biNode = resolve(dictGet(dict, "BlackIs1"));
  const eolNode = resolve(dictGet(dict, "EndOfLine"));
  const baNode = resolve(dictGet(dict, "EncodedByteAlign"));
  return {
    ColorTransform: colorTransform?.kind === "number" ? colorTransform.value : undefined,
    Predictor: p?.kind === "number" ? p.value : undefined,
    Colors: c?.kind === "number" ? c.value : undefined,
    BitsPerComponent: b?.kind === "number" ? b.value : undefined,
    Columns: cols?.kind === "number" ? cols.value : undefined,
    EarlyChange: ec?.kind === "number" ? ec.value : undefined,
    K: kNode?.kind === "number" ? kNode.value : undefined,
    Rows: rowsNode?.kind === "number" ? rowsNode.value : undefined,
    BlackIs1: biNode?.kind === "boolean" ? biNode.value : undefined,
    EndOfLine: eolNode?.kind === "boolean" ? eolNode.value : undefined,
    EncodedByteAlign: baNode?.kind === "boolean" ? baNode.value : undefined,
  };
}

export function decodeStreamObject(
  stream: PdfCosStream,
  maxDecodedBytes = DEFAULT_MAX_DECODED_BYTES,
  resolve: (node: PdfCosNode | undefined) => PdfCosNode | undefined = n => n,
  rejectInvalidDistances = false,
  memory?: PdfMemoryArena,
  decodeDct = false
): Uint8Array {
  const filterNode = resolve(dictGet(stream.dict, "Filter") ?? dictGet(stream.dict, "F"));
  if (!filterNode) return stream.rawBytes;

  const parmsNode = resolve(dictGet(stream.dict, "DecodeParms") ?? dictGet(stream.dict, "DP"));
  if (filterNode.kind === "name") {
    const parms = parmsNode?.kind === "dict" ? extractDecodeParms(parmsNode, resolve) : undefined;
    return decodePdfFilter(filterNode.decoded, stream.rawBytes, parms, maxDecodedBytes, rejectInvalidDistances, memory, decodeDct);
  }
  if (filterNode.kind === "array") {
    const filters: string[] = [];
    for (const item of filterNode.items) {
      const resolvedItem = resolve(item);
      if (resolvedItem?.kind === "name") filters.push(resolvedItem.decoded);
    }
    const parmsList: (PdfFilterDecodeParms | undefined)[] = [];
    if (parmsNode?.kind === "array") {
      for (const item of parmsNode.items) {
        const resolvedItem = resolve(item);
        parmsList.push(resolvedItem?.kind === "dict" ? extractDecodeParms(resolvedItem, resolve) : undefined);
      }
    } else if (parmsNode?.kind === "dict") {
      const singleParms = extractDecodeParms(parmsNode, resolve);
      for (const f of filters) {
        if (
          f === "FlateDecode" ||
          f === "Fl" ||
          f === "LZWDecode" ||
          f === "LZW" ||
          f === "CCITTFaxDecode" ||
          f === "CCF" ||
          f === "JBIG2Decode" || f === "DCTDecode" || f === "DCT"
        ) {
          parmsList.push(singleParms);
        } else {
          parmsList.push(undefined);
        }
      }
    }
    return decodePdfFilterPipeline(filters, stream.rawBytes, parmsList, maxDecodedBytes, rejectInvalidDistances, memory, decodeDct);
  }
  return stream.rawBytes;
}
