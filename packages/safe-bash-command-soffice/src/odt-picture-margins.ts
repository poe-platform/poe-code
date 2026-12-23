import type {RetainedImage} from "./retained-blocks.js";

// Drawing shapes round signed coordinates away from zero at half a twip.
const round = (value: number) => Math.trunc(value + (value < 0 ? -0.5 : 0.5));

/** Writer's inline margin correction: compare the MSO base rectangle with rotated snap bounds. */
export function odtPictureMargins(image: RetainedImage): RetainedImage["margins"] {
  const margins = image.margins;
  if (!margins || !image.rotation || image.pagePosition) return margins;
  const radians = image.rotation * Math.PI / 180, cos = Math.cos(radians), sin = Math.sin(radians);
  const width = image.width * 20, height = image.height * 20;
  const flipX = image.flipHorizontal ? -1 : 1, flipY = image.flipVertical ? -1 : 1;
  let x = round((width - width * flipX * cos + height * flipY * sin) / 2);
  let y = round((height - width * flipX * sin - height * flipY * cos) / 2);
  // TRSetBaseGeometry decomposes reflection into a negative Y scale and a
  // rotation. Mirroring its inclusive rectangle moves the origin by width-1;
  // setSize later restores the open width. Keep those two rounding steps.
  const angle = round((image.rotation + (image.flipHorizontal ? 180 : 0)) * 100) / 100 * Math.PI / 180;
  let snapCos = Math.cos(angle), snapSin = Math.sin(angle);
  if (flipX !== flipY) {
    x += round((round(width) - 1) * snapCos);
    y += round((round(width) - 1) * snapSin);
    snapCos = -snapCos; snapSin = -snapSin;
  }
  const baseWidth = round(image.width * 2540 / 72), baseHeight = round(image.height * 2540 / 72);
  const snapWidth = round(baseWidth * 72 / 127), snapHeight = round(baseHeight * 72 / 127);
  const corners = [[0, 0], [snapWidth, 0], [snapWidth, snapHeight], [0, snapHeight]] as const;
  const xs = corners.map(([dx, dy]) => round(x + dx * snapCos - dy * snapSin));
  const ys = corners.map(([dx, dy]) => round(y + dx * snapSin + dy * snapCos));
  const left = round(Math.min(...xs) * 127 / 72), top = round(Math.min(...ys) * 127 / 72);
  const occupiedWidth = round((Math.max(...xs) - Math.min(...xs)) * 127 / 72);
  const occupiedHeight = round((Math.max(...ys) - Math.min(...ys)) * 127 / 72);
  // GraphicImport swaps the MSO base dimensions about the center in this
  // quadrant, before comparing rectangles in hundredths of a millimetre.
  // Its integer division and remainder keep negative angles negative, so
  // -90 and +270 have different margins despite the same orientation.
  const degrees = Math.trunc(image.rotation) % 180;
  const swap = degrees >= 45 && degrees < 135;
  const baseX = swap ? Math.trunc((baseWidth - baseHeight) / 2) : 0;
  const baseY = -baseX;
  const corrected = (margin: number | undefined, difference: number) => round((round((margin ?? 0) * 2540 / 72) + difference) * 72 / 127) / 20;
  return {
    left: corrected(margins.left, left - baseX),
    right: corrected(margins.right, baseX + (swap ? baseHeight : baseWidth) - left - occupiedWidth),
    top: Math.max(0, corrected(margins.top, top - baseY)),
    bottom: Math.max(0, corrected(margins.bottom, baseY + (swap ? baseWidth : baseHeight) - top - occupiedHeight))
  };
}
