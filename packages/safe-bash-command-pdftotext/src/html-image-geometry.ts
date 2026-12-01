import type { PdfRetainedImage } from "@poe-code/pdf-ast";
import type { textPageGeometry } from "./text-geometry.js";

/** Transform the PDF image unit square into the page's top-down display space. */
export function htmlImageGeometry(matrix: PdfRetainedImage["matrix"], page: ReturnType<typeof textPageGeometry>, zoom: number) {
  const [a, b, c, d, e, f] = matrix;
  const [pa, pb, pc, pd, pe, pf] = page.textTransform;
  const xx = (pa * a + pc * b) * zoom, xy = -(pb * a + pd * b) * zoom;
  const yx = -(pa * c + pc * d) * zoom, yy = (pb * c + pd * d) * zoom;
  const x = (pa * (c + e) + pc * (d + f) + pe) * zoom;
  const y = (page.height - pb * (c + e) - pd * (d + f) - pf) * zoom;
  // Poppler adds half a pixel before converting to an integer, truncating toward zero.
  const left = Math.trunc(Math.min(x, x + xx, x + yx, x + xx + yx) + 0.5);
  const top = Math.trunc(Math.min(y, y + xy, y + yy, y + xy + yy) + 0.5);
  const width = Math.round(Math.abs(xx) + Math.abs(yx)), height = Math.round(Math.abs(xy) + Math.abs(yy));
  let style = `position:absolute;left:${left}px;top:${top}px;`;
  // Keep the decoded pixels upright in their own coordinate system; CSS applies
  // page rotation, reflection, or shear without stretching into the bounding box.
  if (width && height && (xy !== 0 || yx !== 0 || xx < 0 || yy < 0)) {
    style += `transform-origin:0 0;transform:matrix(${xx / width},${xy / width},${yx / height},${yy / height},${x - left},${y - top});`;
  }
  return { left, top, width, height, style };
}
