import { decodeImage, readExrHeader } from "@poe-code/image-ast/portable";
import { scaleVideoPicture } from "@poe-code/media-codecs";
import { MediaBudgetTracker, type ParseMediaOptions } from "../types.js";

/** Preserve linear EXR samples and use FFmpeg's float-to-RGBA conversion. */
export function decodeExr(bytes: Uint8Array, options?: ParseMediaOptions) {
  const { metadata: { width, height, hasAlpha, space }, channels: sourceChannels, pixelAspectRatio } = readExrHeader(bytes);
  const pixelType = sourceChannels.find(channel => channel.name === (space === "b-w" ? "Y" : "R"))!.type;
  const budget = options?.budget ?? new MediaBudgetTracker(options?.limits);
  // FFmpeg's EXR decoder approximates the header float with av_d2q(value, 255).
  let sarWidth = 0, sarHeight = 1;
  if (pixelAspectRatio !== undefined && pixelAspectRatio > 0 && pixelAspectRatio <= 0x7fffffff + 3) {
    for (const max of [255, 0x7fffffff]) {
      let numerator = pixelAspectRatio, denominator = 1;
      let previousWidth = 0, previousHeight = 1, width = 1, height = 0;
      while (denominator) {
        let quotient = Math.floor(numerator / denominator);
        const remainder = numerator - denominator * quotient;
        const nextWidth = quotient * width + previousWidth;
        const nextHeight = quotient * height + previousHeight;
        if (nextWidth > max || nextHeight > max) {
          if (width) quotient = Math.floor((max - previousWidth) / width);
          if (height) quotient = Math.min(quotient, Math.floor((max - previousHeight) / height));
          if (denominator * (2 * quotient * height + previousHeight) > numerator * height) {
            width = quotient * width + previousWidth;
            height = quotient * height + previousHeight;
          }
          break;
        }
        previousWidth = width; previousHeight = height;
        width = nextWidth; height = nextHeight;
        numerator = denominator; denominator = remainder;
      }
      sarWidth = width; sarHeight = height;
      if (sarWidth && sarHeight) break;
    }
  }
  // ff_set_sar rejects ratios that collapse either display dimension below one pixel.
  if (width * sarWidth < sarHeight || height * sarHeight < sarWidth) sarWidth = 0;
  budget.recordFrame(width, height);
  // RGBA8/16/float decode buffers and scanline scratch, planar floats, and converted RGBA.
  budget.allocateMemory(width * height * 76);
  const image = decodeImage(bytes);
  const channels = hasAlpha ? [1, 2, 0, 3] : [1, 2, 0];
  const pixels = new Uint8Array(width * height * channels.length * 4);
  const view = new DataView(pixels.buffer);
  for (let plane = 0; plane < channels.length; plane++) {
    for (let pixel = 0; pixel < width * height; pixel++) {
      if (pixel % 4096 === 0) budget.checkCpu();
      view.setFloat32((plane * width * height + pixel) * 4, image.dataFloat![pixel * 4 + channels[plane]!]!, true);
    }
  }
  const native = { rgba: image.data, pixels, width, height,
    format: hasAlpha ? 177 : 175, colorspace: 5, fullRange: 1 };
  const data = scaleVideoPicture({ ...image, native }, width, height)!;
  return { ...image, data, pixelType, sarWidth, sarHeight, native: { ...native, rgba: data } };
}
