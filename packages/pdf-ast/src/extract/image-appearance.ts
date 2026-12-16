import { dictGet, type PdfCosDict, type PdfCosNode } from "../ast.js";
import { multiplyMatrices, transformPoint } from "../content/evaluator.js";

type Matrix = [number, number, number, number, number, number];

/** Place an appearance in default page space, independent of the page's final CTM. */
export function* imageAppearanceMatrixSteps(annotation: PdfCosDict, appearance: PdfCosDict): Generator<PdfCosNode | undefined, Matrix | undefined, PdfCosNode | undefined> {
  const rect = yield dictGet(annotation, "Rect"), bbox = yield dictGet(appearance, "BBox");
  if (rect?.kind !== "array" || rect.items.length < 4 || bbox?.kind !== "array" || bbox.items.length < 4) return;
  const r: number[] = [], b: number[] = [];
  for (let i = 0; i < 4; i++) {
    const rv = yield rect.items[i], bv = yield bbox.items[i];
    r.push(rv?.kind === "number" ? rv.value : 0);
    b.push(bv?.kind === "number" ? bv.value : 0);
  }
  const formMatrix = yield dictGet(appearance, "Matrix");
  const matrix: Matrix = [1, 0, 0, 1, 0, 0];
  if (formMatrix?.kind === "array" && formMatrix.items.length >= 6) {
    for (let i = 0; i < 6; i++) {
      const value = yield formMatrix.items[i];
      if (value?.kind === "number") matrix[i] = value.value;
    }
  }
  // Fit the transformed BBox into the normalized annotation Rect.
  const corners = [transformPoint(matrix, b[0]!, b[1]!), transformPoint(matrix, b[2]!, b[1]!),
    transformPoint(matrix, b[0]!, b[3]!), transformPoint(matrix, b[2]!, b[3]!)];
  const x = Math.min(...corners.map(point => point[0])), y = Math.min(...corners.map(point => point[1]));
  const width = Math.max(...corners.map(point => point[0])) - x, height = Math.max(...corners.map(point => point[1])) - y;
  const sx = width === 0 ? 1 : Math.abs(r[2]! - r[0]!) / width;
  const sy = height === 0 ? 1 : Math.abs(r[3]! - r[1]!) / height;
  return multiplyMatrices(matrix, [sx, 0, 0, sy, Math.min(r[0]!, r[2]!) - sx * x, Math.min(r[1]!, r[3]!) - sy * y]);
}
