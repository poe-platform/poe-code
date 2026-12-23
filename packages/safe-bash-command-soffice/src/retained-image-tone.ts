import {decodePngToStorage, decodeJpegToStorage, encodePngFromStorage} from "@poe-code/image-ast";
import type {PagedStorage} from "@poe-code/safe-fs/storage";
import {yieldTurn} from "safe-bash-contracts/yield";
import type {RetainedImage} from "./retained-blocks.js";
import {RetainedSpans} from "./retained-spans.js";
import {monochromePicturePixels} from "./odt-image.js";
import {docxPictureTone} from "./docx-picture-tone.js";

/** Bake DrawingML tone changes that ODF graphic properties cannot represent. */
export async function retainImageTone(storage: PagedStorage, image: RetainedImage, signal: AbortSignal, duotone?: readonly [number, number]): Promise<RetainedImage> {
  // The exact DrawingML washout preset stays editable and keeps its source bitmap.
  if (image.brightness === 70000 && image.contrast === -70000)
    return {...image, colorMode: "watermark", brightness: 0, contrast: 0};
  // DrawingML import truncates thousandths to signed whole percentages.
  const brightness = Math.trunc((image.brightness ?? 0) / 1000);
  const contrast = Math.trunc((image.contrast ?? 0) / 1000);
  const combined = Boolean(brightness && contrast);
  const threshold = image.colorMode === "mono" && image.monochromeThreshold !== undefined && image.monochromeThreshold !== 50000
    ? Math.trunc(image.monochromeThreshold * 255 / 100000) : undefined;
  if (!combined && threshold === undefined && !duotone) return image;
  const source = {size: image.size, read: (offset: number, length: number) => storage.read(image.position + offset, length)};
  const signature = await source.read(0, Math.min(8, source.size));
  const decoded = signature[0] === 255 && signature[1] === 216
    ? await decodeJpegToStorage(source, storage, signal)
    : await decodePngToStorage(source, storage, signal, {unlimited: true});
  const channels = combined ? docxPictureTone(image.brightness, image.contrast) : undefined;
  for (let offset = 0; offset < decoded.width * decoded.height * 4; offset += 16384) {
    signal.throwIfAborted();
    const bytes = await storage.read(decoded.position + offset, Math.min(16384, decoded.width * decoded.height * 4 - offset));
    if (duotone) for (let pixel = 0; pixel < bytes.length; pixel += 4) {
      const luminance = (76 * bytes[pixel]! + 151 * bytes[pixel + 1]! + 29 * bytes[pixel + 2]!) >> 8;
      // BitmapDuoToneFilter truncates each endpoint contribution separately.
      for (let channel = 0; channel < 3; channel++) {
        const shift = (2 - channel) * 8;
        bytes[pixel + channel] = Math.floor(((duotone[0] >> shift) & 255) * (255 - luminance) / 255)
          + Math.floor(((duotone[1] >> shift) & 255) * luminance / 255);
      }
    }
    // Writer bakes non-default bilevel thresholds before brightness/contrast,
    // preserving alpha and leaving the standard 50% mode editable.
    if (threshold !== undefined) monochromePicturePixels(bytes, threshold);
    if (channels) for (let pixel = 0; pixel < bytes.length; pixel += 4)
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
