/** Validate the primary clean aperture in coded-pixel coordinates, before irot/imir. */
export function readHeifCleanAperture(bytes: Uint8Array, storedWidth: number, storedHeight: number): { width: number; height: number } | undefined {
  if (bytes.length < 32) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(0) / view.getUint32(4);
  const height = view.getUint32(8) / view.getUint32(12);
  const x = (storedWidth - width) / 2 + view.getInt32(16) / view.getUint32(20);
  const y = (storedHeight - height) / 2 + view.getInt32(24) / view.getUint32(28);
  if (![width, height, x, y].every(Number.isSafeInteger) || width <= 0 || height <= 0
    || x < 0 || y < 0 || x + width > storedWidth || y + height > storedHeight) return undefined;
  return { width, height };
}
