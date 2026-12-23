import {decodePngToStorage, decodeJpegToStorage, encodePngFromStorage} from "@poe-code/image-ast";
import type {PagedStorage} from "@poe-code/safe-fs/storage";
import {yieldTurn} from "safe-bash-contracts/yield";
import type {RetainedImage} from "./retained-blocks.js";
import {RetainedSpans} from "./retained-spans.js";
import {monochromePicturePixels} from "./odt-image.js";

/** Bake DrawingML tone changes that ODF graphic properties cannot represent. */
export async function retainImageTone(storage: PagedStorage, image: RetainedImage, signal: AbortSignal): Promise<RetainedImage> {
  // DrawingML import truncates thousandths to signed whole percentages.
  const brightness = Math.trunc((image.brightness ?? 0) / 1000);
  const contrast = Math.trunc((image.contrast ?? 0) / 1000);
  const combined = Boolean(brightness && contrast);
  const threshold = image.colorMode === "mono" && image.monochromeThreshold !== undefined && image.monochromeThreshold !== 50000
    ? Math.trunc(image.monochromeThreshold * 255 / 100000) : undefined;
  if (!combined && threshold === undefined) return image;
  const source = {size: image.size, read: (offset: number, length: number) => storage.read(image.position + offset, length)};
  const signature = await source.read(0, Math.min(8, source.size));
  const decoded = signature[0] === 255 && signature[1] === 216
    ? await decodeJpegToStorage(source, storage, signal)
    : await decodePngToStorage(source, storage, signal, {unlimited: true});
  // LibreOffice Bitmap::Adjust with MSO brightness applies half the brightness
  // before contrast and half after, then rounds and saturates just once.
  const slope = contrast >= 0 ? 128 / (128 - 1.27 * contrast) : (128 + 1.27 * contrast) / 128;
  const halfBrightness = brightness * 2.55 / 2;
  const channels = Uint8Array.from({length: 256}, (_, value) =>
    Math.max(0, Math.min(255, Math.round((value + halfBrightness - 128) * slope + 128 + halfBrightness))));
  for (let offset = 0; offset < decoded.width * decoded.height * 4; offset += 16384) {
    signal.throwIfAborted();
    const bytes = await storage.read(decoded.position + offset, Math.min(16384, decoded.width * decoded.height * 4 - offset));
    // Writer bakes non-default bilevel thresholds before brightness/contrast,
    // preserving alpha and leaving the standard 50% mode editable.
    if (threshold !== undefined) monochromePicturePixels(bytes, threshold);
    if (combined) for (let pixel = 0; pixel < bytes.length; pixel += 4)
      for (let channel = 0; channel < 3; channel++) bytes[pixel + channel] = channels[bytes[pixel + channel]!]!;
    await storage.write(decoded.position + offset, bytes);
    await yieldTurn(signal);
  }
  const encoded = new RetainedSpans(storage, signal);
  // Encode the adjusted 8-bit RGBA samples, without stale high-depth/palette data.
  for await (const bytes of encodePngFromStorage({width: decoded.width, height: decoded.height,
    position: decoded.position, format: "png", depth: "uchar", space: "srgb", channels: 4, hasAlpha: decoded.hasAlpha, density: decoded.density,
    ...(decoded.resolution ? {resolution: decoded.resolution} : {})}, storage, signal)) {
    const position = await storage.append(bytes);
    await encoded.add({position, size: bytes.length});
  }
  return {...image, ...await encoded.finish(),
    ...(combined ? {brightness: 0, contrast: 0} : {}),
    ...(threshold !== undefined ? {colorMode: undefined, monochromeThreshold: undefined} : {})};
}
