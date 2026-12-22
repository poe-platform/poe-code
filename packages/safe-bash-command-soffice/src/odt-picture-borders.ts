import {cosArray, cosNumber, type PdfContentNode, type PdfPage} from "@poe-code/pdf-ast";
import type {OdpCellBorders} from "./odp-cell-borders.js";
import type {OdtImageMargins} from "./odt-image.js";
import {odtPictureShadowBox, type OdtPictureShadow} from "./odt-picture-shadow.js";

export function odtPictureContentBox(borders: OdpCellBorders | undefined, x: number, y: number, width: number, height: number, padding?: OdtImageMargins) {
  const left = (borders?.left?.width ?? 0) + (padding?.left ?? 0), right = (borders?.right?.width ?? 0) + (padding?.right ?? 0);
  const top = (borders?.top?.width ?? 0) + (padding?.top ?? 0), bottom = (borders?.bottom?.width ?? 0) + (padding?.bottom ?? 0);
  return {x: x + left, y: y + bottom, width: Math.max(0, width - left - right), height: Math.max(0, height - top - bottom)};
}

export function* odtPictureBorderLines(borders: OdpCellBorders, x: number, y: number, width: number, height: number) {
  for (const edge of ["top", "right", "bottom", "left"] as const) {
    const border = borders[edge];
    if (!border) continue;
    const double = border.style === "double", strokeWidth = double ? border.width / 3 : border.width;
    for (const inner of double ? [false, true] : [false]) {
      const inset = inner ? strokeWidth * 2 : 0;
      const left = x + (inner && borders.left?.style === "double" ? borders.left.width * 2 / 3 : 0);
      const right = x + width - (inner && borders.right?.style === "double" ? borders.right.width * 2 / 3 : 0);
      const top = y + height - (inner && borders.top?.style === "double" ? borders.top.width * 2 / 3 : 0);
      const bottom = y + (inner && borders.bottom?.style === "double" ? borders.bottom.width * 2 / 3 : 0);
      const horizontal = edge === "top" || edge === "bottom";
      const across = edge === "left" ? x + inset + strokeWidth / 2 : x + width - inset - strokeWidth / 2;
      const down = edge === "top" ? y + height - inset - strokeWidth / 2 : y + inset + strokeWidth / 2;
      yield {x1: horizontal ? left : across, y1: horizontal ? down : top,
        x2: horizontal ? right : across, y2: horizontal ? down : bottom, width: strokeWidth,
        color: [0, 2, 4].map(offset => parseInt(border.color.slice(offset, offset + 2), 16) / 255), style: border.style};
    }
  }
}

/** Inset only the painted image; paragraph layout continues to use the outer frame. */
export function paintOdtPictureFrame(page: PdfPage, borders: OdpCellBorders | undefined, x: number, y: number, width: number, height: number, shadow?: OdtPictureShadow, padding?: OdtImageMargins): void {
  if (!borders && !shadow && !padding) return;
  const content = page.getContentAst(), image = content.pop()!;
  const frame = shadow ? odtPictureShadowBox(shadow, x, y, width, height) : {x, y, width, height};
  const box = odtPictureContentBox(borders, frame.x, frame.y, frame.width, frame.height, padding);
  const sx = box.width / width, sy = box.height / height;
  const ops: PdfContentNode[] = [{kind: "graphics-group", ops: [
    {kind: "state-op", operator: "cm", operands: [sx, 0, 0, sy, box.x - x * sx, box.y - y * sy].map(value => cosNumber(value))}, image
  ]}];
  if (shadow) for (const rect of odtPictureShadowBox(shadow, x, y, width, height).rectangles) ops.push({kind: "graphics-group", ops: [
    {kind: "state-op", operator: "rg", operands: shadow.color.map(value => cosNumber(value))},
    {kind: "path-op", segments: [{kind: "rect", ...rect}], paint: "f"}
  ]});
  for (const line of odtPictureBorderLines(borders ?? {}, frame.x, frame.y, frame.width, frame.height)) ops.push({kind: "graphics-group", ops: [
    {kind: "state-op", operator: "RG", operands: line.color.map(value => cosNumber(value))},
    {kind: "state-op", operator: "w", operands: [cosNumber(line.width)]},
    ...(line.style === "dashed" ? [{kind: "state-op" as const, operator: "d", operands: [cosArray([8, 2.5].map(value => cosNumber(value))), cosNumber(0)]}] : []),
    {kind: "path-op", segments: [{kind: "move", x: line.x1, y: line.y1}, {kind: "line", x: line.x2, y: line.y2}], paint: "S"}
  ]});
  content.push({kind: "graphics-group", ops});
  page.setContentAst(content);
}
