/** Invert decoded RGB after picture adjustments; preserve opacity. */
export function invertPicturePixels(bytes: Uint8Array): void {
  for (let pixel = 0; pixel < bytes.length; pixel += 4)
    for (let channel = 0; channel < 3; channel++)
      bytes[pixel + channel] = 255 - bytes[pixel + channel]!;
}
