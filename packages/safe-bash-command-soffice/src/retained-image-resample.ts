import type { StoredRgbaImage } from "@poe-code/image-ast";
import type { PagedStorage } from "@poe-code/safe-fs/storage";
import { yieldTurn } from "safe-bash-contracts/yield";

/** LibreOffice's pixel lattice and integer Lanczos3 convolution, in caller storage. */
export async function resamplePdfImage(image: StoredRgbaImage, storage: PagedStorage, dimensions: {width: number; height: number}, signal: AbortSignal): Promise<StoredRgbaImage> {
  signal.throwIfAborted();
  // Match BitmapScaleConvolutionFilter's smaller intermediate, including its tie order.
  const horizontalFirst = image.height * dimensions.width < dimensions.height * image.width;
  for (const vertical of horizontalFirst ? [false, true] : [true, false]) {
    const sourceSize = vertical ? image.height : image.width, targetSize = vertical ? dimensions.height : dimensions.width;
    if (sourceSize === targetSize) continue;
    const width = vertical ? image.width : targetSize, height = vertical ? targetSize : image.height;
    const position = storage.allocate(width * height * 4), scale = targetSize / sourceSize, radius = 3 / scale;
    const pages = new Map<number, Uint8Array>(), output = new Uint8Array(16384);
    let used = 0, written = 0, work = 0;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const center = (vertical ? y : x) / scale;
      let total = 0, red = 0, green = 0, blue = 0, transparency = 0;
      for (let sample = Math.floor(center - radius); sample <= Math.ceil(center + radius); sample++) {
        signal.throwIfAborted();
        if (++work % 4096 === 0) await yieldTurn(signal);
        const distance = scale * (center - sample), angle = Math.PI * distance, third = Math.PI * (distance / 3);
        const weight = Math.abs(distance) >= 3 ? 0 : distance === 0 ? 255
          : Math.trunc((Math.sin(angle) / angle) * (Math.sin(third) / third) * 255);
        if (weight === 0) continue;
        const coordinate = Math.max(0, Math.min(sourceSize - 1, sample));
        const offset = (vertical ? coordinate * image.width + x : y * image.width + coordinate) * 4;
        const page = Math.floor(offset / 4096);
        let bytes = pages.get(page);
        if (!bytes) {
          bytes = await storage.read(image.position + page * 4096, Math.min(4096, image.width * image.height * 4 - page * 4096));
          signal.throwIfAborted();
          if (pages.size === 32) pages.delete(pages.keys().next().value!);
          pages.set(page, bytes);
        }
        const local = offset % 4096;
        total += weight;
        red += weight * bytes[local]!; green += weight * bytes[local + 1]!; blue += weight * bytes[local + 2]!;
        // PDFWriter scales an inverted AlphaMask, then uses Decode [1 0].
        // Truncate transparency per pass; RGB remains independent of the mask.
        transparency += weight * (255 - bytes[local + 3]!);
      }
      output[used++] = Math.max(0, Math.min(255, Math.trunc(red / total)));
      output[used++] = Math.max(0, Math.min(255, Math.trunc(green / total)));
      output[used++] = Math.max(0, Math.min(255, Math.trunc(blue / total)));
      output[used++] = 255 - Math.max(0, Math.min(255, Math.trunc(transparency / total)));
      if (used === output.length) {
        await storage.write(position + written, output);
        written += used; used = 0;
      }
    }
    signal.throwIfAborted();
    if (used) await storage.write(position + written, output.subarray(0, used));
    signal.throwIfAborted();
    image = {...image, position, width, height};
  }
  return image;
}
