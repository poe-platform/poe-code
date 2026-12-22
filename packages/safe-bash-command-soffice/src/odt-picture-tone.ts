import {decodePngToStorage, decodeJpegToStorage, encodePngFromStorage} from "@poe-code/image-ast";
import type {PagedStorage} from "@poe-code/safe-fs/storage";
import {yieldTurn} from "safe-bash-contracts/yield";
import type {SofficeSnapshot} from "./retained-input.js";
import {RetainedSpans} from "./retained-spans.js";

export function odtPictureTone(luminance?: string, contrast?: string): Uint8Array | undefined {
  const [brightness, amount] = [luminance, contrast].map(value => {
    if (value === undefined) return 0;
    const text = value.trim(), number = Number(text.slice(0, -1));
    if (text.length > 64 || !text.endsWith("%") || !text.slice(0, -1).trim()
      || !Number.isFinite(number) || number < -100 || number > 100)
      throw new Error("Invalid ODT picture tone");
    return number;
  });
  if (!brightness && !amount) return undefined;
  // Writer applies contrast before brightness, with a single rounding/clamp.
  const slope = amount! >= 0 ? 128 / (128 - 1.27 * amount!) : (128 + 1.27 * amount!) / 128;
  const offset = brightness! * 2.55 + 128 - slope * 128;
  return Uint8Array.from({length: 256}, (_, channel) => Math.max(0, Math.min(255, Math.round(channel * slope + offset))));
}

export function applyPictureTone(bytes: Uint8Array, channels: Uint8Array): void {
  for (let pixel = 0; pixel < bytes.length; pixel += 4)
    for (let channel = 0; channel < 3; channel++) bytes[pixel + channel] = channels[bytes[pixel + channel]!]!;
}

export async function retainOdtPictureTone(storage: PagedStorage, image: SofficeSnapshot, channels: Uint8Array, signal: AbortSignal): Promise<SofficeSnapshot> {
  const source = {size: image.size, read: (offset: number, length: number) => storage.read(image.position + offset, length)};
  const signature = await source.read(0, Math.min(8, source.size));
  const decoded = signature[0] === 255 && signature[1] === 216
    ? await decodeJpegToStorage(source, storage, signal)
    : await decodePngToStorage(source, storage, signal, {unlimited: true});
  for (let offset = 0; offset < decoded.width * decoded.height * 4; offset += 16384) {
    signal.throwIfAborted();
    const bytes = await storage.read(decoded.position + offset, Math.min(16384, decoded.width * decoded.height * 4 - offset));
    applyPictureTone(bytes, channels);
    await storage.write(decoded.position + offset, bytes);
    await yieldTurn(signal);
  }
  const encoded = new RetainedSpans(storage, signal);
  // Re-encode adjusted RGBA only; do not retain stale palette/high-depth samples.
  for await (const bytes of encodePngFromStorage({width: decoded.width, height: decoded.height,
    position: decoded.position, format: "png", depth: "uchar", space: "srgb", channels: 4, hasAlpha: decoded.hasAlpha, density: decoded.density,
    ...(decoded.resolution ? {resolution: decoded.resolution} : {})}, storage, signal)) {
    const position = await storage.append(bytes);
    await encoded.add({position, size: bytes.length});
  }
  return encoded.finish();
}
