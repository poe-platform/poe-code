import type { HeifRuntime } from "./heif-runtime/runtime.js";
import type { OutputEncodeOptions, RgbaImage } from "../ast.js";

export function createHeifCodec(width: number, height: number): HeifRuntime {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0 || width * height > 16777216)
    throw new RangeError("HEIF codec exceeds the 16 megapixel limit");
  // Bun loads this sibling on demand; portable and compiled bundles embed it.
  const { default: createHeifRuntime }: typeof import("./heif-runtime/runtime.js") = require("./heif-runtime/runtime.js");
  return createHeifRuntime({ locateFile: path => path, printErr() {} });
}

export function checkHeifResult(codec: HeifRuntime, result: number): void {
  if (result) return;
  const start = codec._codec_error();
  let end = start;
  while (end < start + 255 && codec.HEAPU8[end]) end++;
  throw new Error(`HEIF codec: ${new TextDecoder().decode(codec.HEAPU8.subarray(start, end)) || "memory limit exceeded"}`);
}

export function allocateHeifInput(codec: HeifRuntime, length: number): number {
  if (!Number.isSafeInteger(length) || length <= 0 || length > 67108864)
    throw new RangeError("HEIF input exceeds the 64 MiB limit");
  const pointer = codec._malloc(length);
  if (!pointer) throw new RangeError("HEIF codec memory limit exceeded");
  return pointer;
}

export function finishHeifEncoding(codec: HeifRuntime,
  image: Pick<RgbaImage, "hasAlpha" | "icc" | "orientation">,
  options: Pick<OutputEncodeOptions, "format" | "compression" | "quality" | "lossless" | "orientation" | "chromaSubsampling">): void {
  if (image.icc) {
    const pointer = allocateHeifInput(codec, image.icc.length);
    try {
      codec.HEAPU8.set(image.icc, pointer);
      checkHeifResult(codec, codec._codec_profile(pointer, image.icc.length));
    } finally { codec._free(pointer); }
  }
  checkHeifResult(codec, codec._codec_encode(
    Number((options.compression ?? (options.format === "avif" ? "av1" : "hevc")) === "av1"),
    options.quality ?? 50, Number(options.lossless ?? false), Number(image.hasAlpha),
    options.orientation ?? image.orientation ?? 1,
    options.chromaSubsampling === undefined ? 0 : options.chromaSubsampling === "4:4:4" ? 444 : 420));
}
