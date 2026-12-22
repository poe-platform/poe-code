import {odfDrawTransform} from "./odf-draw-transform.js";
import type {OdtImageMargins} from "./odt-image.js";

/** Writer rotates the original bitmap around its center and lays out its bounds. */
export function odtImageRotation(placement: {width: number; height: number; pagePosition: {x: number; y: number} | undefined}, margins: OdtImageMargins, transform: string | undefined): number {
  if (!transform) return 0;
  const origin = {x: 0, y: 0}, axis = {x: 1, y: 0};
  odfDrawTransform([origin, axis], transform);
  // GraphicRotation is stored in tenths of a degree, clockwise on the page.
  const rotation = (Math.round(Math.atan2(axis.y - origin.y, axis.x - origin.x) * 1800 / Math.PI) % 3600 + 3600) % 3600 / 10;
  if (!rotation) return 0;
  // Draw exports inclusive twip extents, minus one hundredth of a millimeter.
  // Undo that convention before applying the rotation to the original bitmap.
  placement.width = (Math.round((Math.round(placement.width * 2540 / 72) + 1) * 72 / 127) - 1) / 20;
  placement.height = (Math.round((Math.round(placement.height * 2540 / 72) + 1) * 72 / 127) - 1) / 20;
  if (placement.width <= 0 || placement.height <= 0) throw new Error("Invalid ODT image dimensions");
  if (placement.pagePosition) {
    const center = {x: placement.width / 2, y: placement.height / 2};
    odfDrawTransform([center], transform);
    placement.pagePosition = {...placement.pagePosition, x: center.x - placement.width / 2, y: center.y - placement.height / 2};
  } else {
    const radians = rotation * Math.PI / 180, cos = Math.abs(Math.cos(radians)), sin = Math.abs(Math.sin(radians));
    const horizontal = (placement.width * cos + placement.height * sin - placement.width) / 2;
    const vertical = (placement.width * sin + placement.height * cos - placement.height) / 2;
    margins.left = (margins.left ?? 0) + horizontal;
    margins.right = (margins.right ?? 0) + horizontal;
    margins.top = (margins.top ?? 0) + vertical;
    margins.bottom = (margins.bottom ?? 0) + vertical;
  }
  return rotation;
}
