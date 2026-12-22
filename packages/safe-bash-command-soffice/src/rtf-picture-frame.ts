/** Writer's SwAlignRect aligns the paint frame inward on its 720-DPI device
 * (two twips per pixel), in page space.
 * Keep this independent of the bitmap origin and of authored source cropping. */
export function rtfPictureFrame(x: number, y: number, width: number, height: number, pageHeight: number): {x: number; y: number; width: number; height: number} {
  const left = Math.ceil(Math.round(x * 20) / 2);
  const top = Math.ceil(Math.round((pageHeight - y - height) * 20) / 2);
  const right = Math.floor(Math.round((x + width) * 20) / 2);
  const bottom = Math.floor(Math.round((pageHeight - y) * 20) / 2);
  // PDFPage serializes the clip polygon with appendDouble at three digits.
  // Subtracting the integral part first also preserves its floating-point ties.
  const pdf = (value: number) => {
    const magnitude = Math.abs(value), integer = Math.trunc(magnitude), fraction = magnitude - integer;
    return Math.sign(value) * (integer + (1 - fraction <= 0.001 ? 1 : Math.trunc(fraction * 1000) / 1000));
  };
  return {x: pdf(left / 10), y: pdf(pageHeight - bottom / 10), width: pdf(Math.max(0, right - left) / 10), height: pdf(Math.max(0, bottom - top) / 10)};
}
