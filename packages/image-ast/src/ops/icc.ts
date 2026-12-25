import type { ImageAstNode, RgbaImage } from "../ast.js";
import { loadPdf } from "../pdf-runtime.js";

// CC0 compact profiles, unchanged from libvips 8.17.3:
// https://github.com/libvips/libvips/tree/v8.17.3/libvips/colour/profiles
const profiles = new Map<string, Uint8Array>([
  ["srgb", Uint8Array.from(atob("AAAB4GxjbXMEIAAAbW50clJHQiBYWVogB+IAAwAUAAkADgAdYWNzcE1TRlQAAAAAc2F3c2N0cmwAAAAAAAAAAAAAAAAAAPbWAAEAAAAA0y1oYW5keem/Vlo+AbaDI4VVRvdPqgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAKZGVzYwAAAPwAAAAkY3BydAAAASAAAAAid3RwdAAAAUQAAAAUY2hhZAAAAVgAAAAsclhZWgAAAYQAAAAUZ1hZWgAAAZgAAAAUYlhZWgAAAawAAAAUclRSQwAAAcAAAAAgZ1RSQwAAAcAAAAAgYlRSQwAAAcAAAAAgbWx1YwAAAAAAAAABAAAADGVuVVMAAAAIAAAAHABzAFIARwBCbWx1YwAAAAAAAAABAAAADGVuVVMAAAAGAAAAHABDAEMAMAAAWFlaIAAAAAAAAPbWAAEAAAAA0y1zZjMyAAAAAAABDD8AAAXd///zJgAAB5AAAP2S///7of///aIAAAPcAADAcVhZWiAAAAAAAABvoAAAOPIAAAOPWFlaIAAAAAAAAGKWAAC3iQAAGNpYWVogAAAAAAAAJKAAAA+FAAC2xHBhcmEAAAAAAAMAAAACZmkAAPKnAAANWQAAE9AAAApb"), char => char.charCodeAt(0))],
  ["p3", Uint8Array.from(atob("AAAB4GxjbXMEIAAAbW50clJHQiBYWVogB+IAAwAUAAkADgAdYWNzcE1TRlQAAAAAc2F3c2N0cmwAAAAAAAAAAAAAAAAAAPbWAAEAAAAA0y1oYW5kguKocouKP/clPrmS7iTWrgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAKZGVzYwAAAPwAAAAkY3BydAAAASAAAAAid3RwdAAAAUQAAAAUY2hhZAAAAVgAAAAsclhZWgAAAYQAAAAUZ1hZWgAAAZgAAAAUYlhZWgAAAawAAAAUclRSQwAAAcAAAAAgZ1RSQwAAAcAAAAAgYlRSQwAAAcAAAAAgbWx1YwAAAAAAAAABAAAADGVuVVMAAAAIAAAAHABzAFAAMwBDbWx1YwAAAAAAAAABAAAADGVuVVMAAAAGAAAAHABDAEMAMAAAWFlaIAAAAAAAAPbWAAEAAAAA0y1zZjMyAAAAAAABDEIAAAXe///zJQAAB5MAAP2Q///7of///k4AAAOaAADAFFhZWiAAAAAAAACD3wAAPb8AAAAAWFlaIAAAAAAAAEq/AACxNwAACrVYWVogAAAAAAAAKDgAABEKAADIeHBhcmEAAAAAAAMAAAACZmkAAPKnAAANWQAAE9AAAApb"), char => char.charCodeAt(0))]
]);

export function createIccImageTransform(image: Pick<RgbaImage, "icc">, operation: Extract<ImageAstNode, { kind: "withIccProfile" }>) {
  const destination = profiles.get(operation.profile);
  if (!destination) throw new Error(`Unsupported ICC profile: ${operation.profile}`);
  const source = operation.ignoreInput ? profiles.get("srgb")! : image.icc ?? profiles.get("srgb")!;
  const convert = loadPdf().createIccColorTransform(source, destination);
  if (!convert) throw new Error("Invalid or unsupported input ICC profile");
  return createPixelTransform(convert, operation.attach ? destination : undefined);
}

/** Decoders expose RGB/gray samples; unsupported profiles retain their pixels. */
export function createInputIccImageTransform(image: Pick<RgbaImage, "icc">) {
  const source = image.icc;
  if (!source || source.length < 132 || source.length > 16 * 1024 * 1024) return;
  const space = new DataView(source.buffer, source.byteOffset, source.byteLength).getUint32(16);
  if (space !== 0x52474220 && space !== 0x47524159) return;
  const destination = profiles.get("srgb")!;
  const convert = loadPdf().createIccColorTransform(source, destination);
  if (convert) return createPixelTransform(convert, destination);
}

function createPixelTransform(convert: (components: readonly number[]) => readonly number[], profile?: Uint8Array) {
  return (input: RgbaImage, signal?: AbortSignal): RgbaImage => {
    const { icc: ignoredIcc, pngPalette: ignoredPalette, pngIndices: ignoredIndices, indexedColors: ignoredColors,
      evaluateSamples: ignoredSamples, dataFloat: ignoredFloat, hueSamples: ignoredHue, ...metadata } = input;
    const data = new Uint8Array(input.data.length);
    const data16 = input.data16 ? new Uint16Array(input.data16.length) : undefined;
    const samples = input.data16 ?? input.data, range = input.data16 ? 65535 : 255;
    for (let offset = 0; offset < data.length; offset += 4) {
      if (offset % 4096 === 0) signal?.throwIfAborted();
      const rgb = convert([samples[offset]! / range, samples[offset + 1]! / range, samples[offset + 2]! / range]);
      for (let channel = 0; channel < 3; channel++) {
        data[offset + channel] = Math.round(rgb[channel]! * 255);
        if (data16) data16[offset + channel] = Math.round(rgb[channel]! * 65535);
      }
      data[offset + 3] = input.data[offset + 3]!;
      if (data16) data16[offset + 3] = input.data16![offset + 3]!;
    }
    return { ...metadata, data, ...(data16 ? { data16 } : {}), isPalette: false,
      space: "srgb", channels: input.hasAlpha ? 4 : 3,
      ...(profile ? { icc: profile } : {}) };
  };
}
