import { dictGet, type PdfCosDict, type PdfCosNode } from "../ast.js";
import { PdfError } from "../errors.js";
import type { FormAppearanceOptions } from "./form-appearance-chunks.js";

type FrameWork<T> = Generator<PdfCosNode | undefined, T, PdfCosNode | undefined>;

function* numbers(node: PdfCosNode | undefined, limit: number): FrameWork<number[]> {
  const array = yield node;
  if (array?.kind !== "array") return [];
  if (array.items.length > limit) throw new PdfError("E_LIMIT", "PDF form decoration array limit exceeded");
  const values: number[] = [];
  for (const item of array.items) {
    const value = yield item;
    if (value?.kind !== "number" || !Number.isFinite(value.value)) throw new PdfError("E_PARSE", "Invalid PDF form decoration number");
    values.push(value.value);
  }
  return values;
}

/** Invalid old geometry is replaceable; it must not prevent regeneration. */
function* existingFrame(widget: PdfCosDict): FrameWork<{ bbox: number[]; matrix: number[] } | undefined> {
  const ap = yield dictGet(widget, "AP");
  const normal = yield ap?.kind === "dict" ? dictGet(ap, "N") : undefined;
  // Retained readers expose the stream dictionary without loading its bytes.
  const dict = normal?.kind === "stream" ? normal.dict : normal;
  if (dict?.kind !== "dict") return;
  const geometry: number[][] = [];
  for (const [key, length] of [["BBox", 4], ["Matrix", 6]] as const) {
    const node = yield dictGet(dict, key);
    if (key === "Matrix" && !node) { geometry.push([1, 0, 0, 1, 0, 0]); continue; }
    if (node?.kind !== "array" || node.items.length !== length) return;
    const values: number[] = [];
    for (const item of node.items) {
      const value = yield item;
      if (value?.kind !== "number" || !Number.isFinite(value.value)) return;
      values.push(value.value);
    }
    geometry.push(values);
  }
  const [bbox, matrix] = geometry as [number[], number[]];
  const width = bbox[2]! - bbox[0]!, height = bbox[3]! - bbox[1]!;
  const determinant = matrix[0]! * matrix[3]! - matrix[1]! * matrix[2]!;
  if (width <= 0 || height <= 0 || !Number.isFinite(width) || !Number.isFinite(height) || !Number.isFinite(determinant) || determinant === 0) return;
  return { bbox, matrix };
}

function color(values: number[], stroke = false): string {
  const operator = values.length === 1 ? "g" : values.length === 3 ? "rg" : values.length === 4 ? "k" : undefined;
  if (!operator) throw new PdfError("E_PARSE", "Invalid PDF form decoration color");
  return `${values.join(" ")} ${stroke ? operator.toUpperCase() : operator}`;
}

/** Resolve widget geometry and decoration for both appearance writers. */
export function* formAppearanceFrameSteps(widget: PdfCosDict, width: number, height: number, multiline = false): FrameWork<{ width: number; height: number; bbox: number[]; matrix: number[]; borderInset: number; content: string; combBorder?: FormAppearanceOptions["combBorder"] }> {
  const mk = yield dictGet(widget, "MK"), bs = yield dictGet(widget, "BS");
  const rotationNode = yield mk?.kind === "dict" ? dictGet(mk, "R") : undefined;
  const rotation = rotationNode?.kind === "number" ? ((rotationNode.value % 360) + 360) % 360 : 0;
  // Lay out text and decorations in the unrotated box, then map that box into
  // the widget rectangle using the appearance XObject's matrix.
  let matrix = rotation === 90 ? [0, 1, -1, 0, width, 0]
    : rotation === 180 ? [-1, 0, 0, -1, width, height]
    : rotation === 270 ? [0, -1, 1, 0, 0, height] : [1, 0, 0, 1, 0, 0];
  if (rotation === 90 || rotation === 270) [width, height] = [height, width];
  let bbox = [0, 0, width, height];
  if (rotationNode === undefined) {
    const existing = yield* existingFrame(widget);
    if (existing) {
      ({ bbox, matrix } = existing);
      width = bbox[2]! - bbox[0]!; height = bbox[3]! - bbox[1]!;
    }
  }
  const background = yield* numbers(mk?.kind === "dict" ? dictGet(mk, "BG") : undefined, 4);
  const borderColor = yield* numbers(mk?.kind === "dict" ? dictGet(mk, "BC") : undefined, 4);
  let output = background.length ? `${color(background)} 0 0 ${width} ${height} re f ` : "";
  const oldBorder = yield dictGet(widget, "Border");
  const widthNode = yield bs?.kind === "dict" ? dictGet(bs, "W") : oldBorder?.kind === "array" ? oldBorder.items[2] : undefined;
  if (widthNode && (widthNode.kind !== "number" || !Number.isFinite(widthNode.value))) throw new PdfError("E_PARSE", "Invalid PDF form border width");
  const border = Math.max(0, widthNode?.kind === "number" ? widthNode.value : multiline ? 0 : 1);
  const styleNode = yield bs?.kind === "dict" ? dictGet(bs, "S") : undefined;
  const oldDash = oldBorder?.kind === "array" ? oldBorder.items[3] : undefined;
  const style = styleNode?.kind === "name" ? styleNode.decoded : bs?.kind !== "dict" && oldDash ? "D" : "S";
  let combBorder: FormAppearanceOptions["combBorder"];
  if (border && borderColor.length) {
    let stroke = `${color(borderColor, true)} ${border} w `;
    if (style === "D") {
      const dash = yield* numbers(bs?.kind === "dict" ? dictGet(bs, "D") : oldDash, 256);
      if (dash.some(value => value < 0) || (dash.length && dash.every(value => value === 0))) throw new PdfError("E_PARSE", "Invalid PDF form border dash");
      stroke += `[${(dash.length ? dash : [3]).join(" ")}] 0 d `;
    }
    output += stroke;
    if (style === "S" || style === "D") combBorder = { width: border, stroke };
    output += style === "U" ? `0 ${border / 2} m ${width} ${border / 2} l S `
      : `${border / 2} ${border / 2} ${Math.max(0, width - border)} ${Math.max(0, height - border)} re S `;
    if (style === "B" || style === "I") {
      const b = Math.min(border, width / 4, height / 4);
      const upper = style === "I" ? [0.5] : [1], lower = style === "I" ? [0.75] : (background.length ? background : [1]).map(value => value / 2);
      output += `${color(upper)} ${b} ${b} m ${b} ${height - b} l ${width - b} ${height - b} l ${width - 2 * b} ${height - 2 * b} l ${2 * b} ${height - 2 * b} l ${2 * b} ${2 * b} l h f `;
      output += `${color(lower)} ${b} ${b} m ${width - b} ${b} l ${width - b} ${height - b} l ${width - 2 * b} ${height - 2 * b} l ${width - 2 * b} ${2 * b} l ${2 * b} ${2 * b} l h f `;
    }
  }
  // Keep decoration colors, stroke width and dash isolated from text graphics state.
  const origin = bbox[0] || bbox[1] ? `1 0 0 1 ${bbox[0]} ${bbox[1]} cm\n` : "";
  return { width, height, bbox, matrix, ...(combBorder ? { combBorder } : {}), borderInset: border * (style === "B" || style === "I" ? 2 : 1), content: origin + (output ? `q ${output}Q\n` : "") };
}
