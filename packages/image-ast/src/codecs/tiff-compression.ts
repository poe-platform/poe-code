import {encodePackBits, RustLzwEncoder} from "safe-bash-byte-codec-engine";
import { createGroup4Compressor } from "./tiff-group4.js";
import { createByteCodec } from "@poe-code/compression";
import type { OutputEncodeOptions } from "../ast.js";

/** TIFF FillOrder reverses bits within encoded bytes, before decompression. */
export const tiffReversedBytes = Uint8Array.from({ length: 256 }, (_, byte) => {
  byte = ((byte & 0x55) << 1) | ((byte >>> 1) & 0x55);
  byte = ((byte & 0x33) << 2) | ((byte >>> 2) & 0x33);
  return (byte << 4) | (byte >>> 4);
});

type TiffCompressionOptions = Pick<OutputEncodeOptions, "tiffCompression" | "tiffPredictor" | "tiffIntegerDepth" | "tiffFloatDepth" | "tiffEndian">;

export function tiffPredictor(options?: TiffCompressionOptions): 1 | 2 | undefined {
  if (options?.tiffCompression !== "lzw" && options?.tiffCompression !== "deflate") return undefined;
  if (options.tiffFloatDepth) return undefined;
  if ((options.tiffIntegerDepth ?? 8) < 8) return 1;
  return options.tiffPredictor ?? (options.tiffIntegerDepth === 32 ? 1 : 2);
}

export function createTiffCompressor(options: TiffCompressionOptions | undefined, columns: number, channels: number) {
  if (options?.tiffCompression === "ccittfax4") return createGroup4Compressor(columns);
  const method = options?.tiffCompression, sampleBytes = (options?.tiffFloatDepth ?? options?.tiffIntegerDepth ?? 8) / 8;
  const rowBytes = Math.ceil(columns * channels * sampleBytes), little = options?.tiffEndian !== "msb";
  const previous = tiffPredictor(options) === 2 ? new Uint32Array(channels) : undefined;
  let sample = 0;
  const deflate = method === "deflate" ? createByteCodec({ direction: "encode", format: "zlib", chunkSize: 4096 }) : undefined;
  const lzw = method === "lzw" ? new RustLzwEncoder() : undefined;
  let column = 0;
  return {
    *push(input: Uint8Array, final = false): Generator<Uint8Array> {
      if (previous) {
        const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
        for (let at = 0; at < input.length; at += sampleBytes) {
          const channel = sample % channels;
          const value = sampleBytes === 1 ? input[at]! : sampleBytes === 2 ? view.getUint16(at, little) : view.getUint32(at, little);
          const difference = value - (sample < channels ? 0 : previous[channel]!);
          previous[channel] = value;
          if (sampleBytes === 1) input[at] = difference;
          else if (sampleBytes === 2) view.setUint16(at, difference, little);
          else view.setUint32(at, difference, little);
          if (++sample === columns * channels) sample = 0;
        }
      }
      if (deflate) { yield* deflate.push(input, final); return; }
      if (lzw) { yield* lzw.push(input, final); return; }
      if (method !== "packbits") { if (input.length) yield input; return; }
      const output = new Uint8Array(Math.min(65536, input.length * 2));
      let filled = 0;
      for (let at = 0; at < input.length;) {
        const end = Math.min(input.length, at + rowBytes - column);
        for (const bytes of encodePackBits(input.subarray(at, end))) {
          for (let offset = 0; offset < bytes.length;) {
            const count = Math.min(bytes.length - offset, output.length - filled);
            output.set(bytes.subarray(offset, offset + count), filled);
            filled += count; offset += count;
            if (filled === output.length) { yield output.slice(); filled = 0; }
          }
        }
        column += end - at;
        at = end;
        if (column === rowBytes) column = 0;
      }
      if (filled) yield output.slice(0, filled);
    },
    close() { deflate?.close(); lzw?.close(); }
  };
}
