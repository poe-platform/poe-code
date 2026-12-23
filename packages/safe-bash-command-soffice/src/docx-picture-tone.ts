/** DrawingML tone lookup shared by PDF painting and retained ODT bitmaps. */
export function docxPictureTone(brightness = 0, contrast = 0): Uint8Array | undefined {
  // DrawingML import truncates thousandths to signed whole percentages.
  brightness = Math.trunc(brightness / 1000);
  contrast = Math.trunc(contrast / 1000);
  if (!brightness && !contrast) return undefined;
  // LibreOffice Bitmap::Adjust with MSO brightness applies half the brightness
  // before contrast and half after, then rounds and saturates just once.
  const slope = contrast >= 0 ? 128 / (128 - 1.27 * contrast) : (128 + 1.27 * contrast) / 128;
  const halfBrightness = brightness * 2.55 / 2;
  return Uint8Array.from({length: 256}, (_, value) =>
    Math.max(0, Math.min(255, Math.round((value + halfBrightness - 128) * slope + 128 + halfBrightness))));
}
