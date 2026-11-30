/** Compose primary-item transforms in ipma order, retaining EXIF-style raw-pixel orientation. */
export function composeHeifOrientation(orientation: number | undefined, type: "irot" | "imir", value: number): number {
  let result = orientation ?? 1;
  if (type === "irot") {
    // Each irot unit rotates the already-transformed image 90 degrees counterclockwise.
    for (let turn = 0; turn < (value & 3); turn++)
      result = [8, 5, 6, 7, 4, 1, 2, 3][result - 1]!;
  } else {
    // imir axis 0 exchanges top/bottom; axis 1 exchanges left/right.
    result = (value & 1 ? [2, 1, 4, 3, 6, 5, 8, 7] : [4, 3, 2, 1, 8, 7, 6, 5])[result - 1]!;
  }
  return result;
}
