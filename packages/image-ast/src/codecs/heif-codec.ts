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
  image: Pick<RgbaImage, "hasAlpha" | "icc" | "orientation" | "properties">,
  options: Pick<OutputEncodeOptions, "format" | "compression" | "quality" | "lossless" | "orientation" | "chromaSubsampling" | "heifSpeed" | "chromaDownsampling">): void {
  const speed = options.heifSpeed ?? 8;
  if (!Number.isInteger(speed) || speed < 0 || speed > 9)
    throw new RangeError("HEIF AV1 speed must be an integer from 0 to 9");
  if (image.icc) {
    const pointer = allocateHeifInput(codec, image.icc.length);
    try {
      codec.HEAPU8.set(image.icc, pointer);
      checkHeifResult(codec, codec._codec_profile(pointer, image.icc.length));
    } finally { codec._free(pointer); }
  }
  const clli = image.properties?.["heic:clli"];
  if (clli !== undefined) {
    const fields = heifMetadataFields("heic:clli", clli, ",", 2);
    codec._codec_clli(fields[0]!, fields[1]!);
  }
  const cicp = image.properties?.["heic:cicp"];
  if (cicp !== undefined) {
    const fields = heifMetadataFields("heic:cicp", cicp, "/", 4);
    if (fields[3]! > 1) throw new Error(`Invalid heic:cicp=${cicp}`);
    checkHeifResult(codec, codec._codec_cicp(fields[0]!, fields[1]!, fields[2]!, fields[3]!));
  }
  checkHeifResult(codec, codec._codec_encode(
    Number((options.compression ?? (options.format === "avif" ? "av1" : "hevc")) === "av1"),
    options.quality ?? 50, Number(options.lossless ?? false), Number(image.hasAlpha),
    options.orientation ?? image.orientation ?? 1,
    options.chromaSubsampling === undefined ? 0 : options.chromaSubsampling === "4:4:4" ? 444 : 420, speed,
    options.chromaDownsampling === "nearest-neighbor" ? 1 : options.chromaDownsampling === "average" ? 2 : 0));
}

function heifMetadataFields(name: string, value: string, separator: string, count: number): number[] {
  const fields = value.split(separator).map(field => field.trim());
  if (fields.length !== count || fields.some(field => {
    const digits = field.startsWith("+") ? field.slice(1) : field;
    return digits.length === 0 || [...digits].some(char => char < "0" || char > "9") || Number(field) > 65535;
  })) throw new Error(`Invalid ${name}=${value}`);
  return fields.map(Number);
}
